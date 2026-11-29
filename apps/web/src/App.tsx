/**
 * Shell de la app web (LILA-057): barra superior con los modos, paleta propia de figuras a la
 * izquierda (LILA-207), lienzo al centro, panel derecho con pestañas y barra de estado abajo. La
 * disposición es la del brief `prompts/claude-design-ui.md`; los colores salen todos de los
 * tokens de LILA-112, sin un solo hex aquí.
 *
 * Ni un solo literal de UI aquí: todo el texto que se lee en pantalla sale de `strings.es.ts`
 * (LILA-066), que es también lo que vigila `strings.test.ts`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { failStartup, finishStartup, setStartupLocale } from './startup';
import { calledModels, inPlaceCallers, parseBpmn, readAnnotations, readTextNotes, validateBpmnModel, type ValidatedBpmnModel } from '@lila-modeler/engine/bpmn';
import { buildProcessDocument, DOCX_MIME_TYPE, toDocx, toHtml } from '@lila-modeler/engine/process-document';
import { resolveExtends, resolveScenarioPath, type ResolvedScenario } from '@lila-modeler/engine/schema';
import { compare } from '@lila-modeler/engine';
import { CompareView } from './CompareView';
import { runMetaFrom } from './compareWarnings';
import { changeToken, defaultElement, defaultScenarios, documentToken, escenariosDelProyecto, MODELO_PROYECTO, newModelXml, nextScenarioRevisions, procesoDelProyecto, projectStore, proyectoDeSuelto, readLila, readProject, repositoryToken, tokenPart } from './project';
import { encodeLila, isCurrentRun, processesOf, processIds, processSlug, storedRun, withProcesses, type ProcessDocument } from '@lila-modeler/engine/project';
import { PestanasProcesos } from './PestanasProcesos';
import type { ProcessIR, SimulationProgress } from '@lila-modeler/engine';
import { Lienzo, type Alineacion, type EstadoLienzo, type EventoLienzo, type Modelador, type Servicios } from './Modeler';
import { Paleta } from './Paleta';
import { PaletaComandos, type Comando } from './PaletaComandos';
import { nombreDeTipo, PanelPropiedades } from './PropertiesPanel';
import { duplicarEscenario, problemasEscenario, ScenarioPanel, type Problema } from './ScenarioPanel';
import { ordenarEscenarios, SelectorEscenario } from './SelectorEscenario';
import { TablaResultados, type AvisoDock, type PestanaDock } from './DockSimular';
import { PanelResumen } from './PanelResumen';
import { MenuComparar, VistaComparar, type OpcionComparar } from './VistaComparar';
import { ResultsView } from './ResultsView';
import { graficasDelDocumento, type LogDeCorrida } from './GraficasResultados';
import { TokenSim } from './TokenSim';
import { erroresDeModeloEnVivo, problemasDeModelo, type ErrorDeModelo } from './modeloEnVivo';
import { prepareSimulation, sinHuerfanas } from './simulationGate';
import type { ProjectDocument, StoredRun } from './store/ProjectStore';
import type { SaveOutcome, Ajustes, MenuAction, OpenPathRequest } from '../../desktop/src/bridge.js';
import type { Corrida } from './BottleneckOverlay';
import { problemasPorElemento } from './ValidationMarkers';
import { runInWorker } from './simulationClient';
import { buildReplay, LOG_SAMPLE_LIMIT } from './replay/replayModel';
import { Replay } from './replay/Replay';
import { applyTheme, tokenToCssVar, type Theme } from './theme/applyTheme';
import { TOKEN_NAMES } from './theme/tokens';
import { esDelUsuario, saneaTemas, temaDe, type TemaGuardado } from './theme/temas';
import { sistemaOscuro, temaPorDefecto, type TemaId } from './theme/temaPorDefecto';
import type { Ranuras } from './settings/Apariencia';
// Aliased: `Ajustes` above is already the bridge's settings-payload type (`readSettings`/
// `writeSettings`); this is the dialog body component of the same name (`settings/Ajustes.tsx`).
import { Ajustes as AjustesDialogo } from './settings/Ajustes';
import { About, Karaoke } from './About';
import { flujosSalientes, marcarSalientes } from './flujosSalientes';
import { abrirVentanaFlotante, geometriaDe, geometriaValida, VentanaFlotante, type Geometria } from './VentanaFlotante';
import { Bienvenida } from './Bienvenida';
import { proyectoDeEjemplo, type EjemploId } from './ejemplos';
import type { Recent } from '../../desktop/src/bridge.js';
import { LOCALES, PREFERENCIAS, getLocale, setLocale, strings, useLocale, useStrings, type Locale, type Preferencia } from './i18n';
import { ATAJOS, atajoPorId, coincide, etiqueta, MAC, tooltip, type AtajoId, type AtajoPropio } from './atajos';
import { aPng, descargar, imprimirSvg, nombreArchivo } from './exportarDiagrama';
import { DENSIDAD_IDS, MODO_IDS, PASO_IDS, PESTANA_IDS, type Densidad, type ModoId, type PasoId, type PestanaId, type VerboPerdida } from './ids';
import { datosVistaRapida } from './vistaRapida';
import { construirEtiquetas } from './etiquetasPorcentaje';
import { escribirPorcentaje } from './repartoRutas';
import { esUnidadTiempo } from './scenarioFields';
import { apply as aplicarCarriles, useCarriles } from './carrilClic';
// Único punto de la SPA que conoce la implementación concreta (LILA-058, ADR-023): el resto
// del shell habla con `store` solo por el tipo `ProjectStore`. Cambiar de modalidad —
// `DesktopStore` (LILA-071), `RemoteStore` (LILA-086)— es cambiar esta línea.
import type { ProjectStore } from './store/ProjectStore';
// El benchmark se compila dentro del bundle: es el único archivo que la app trae de serie, y
// así no hay que copiarlo a `public/` ni abrir `examples/` con `server.fs.allow`.
import pedido from '../../../examples/pedido/model.bpmn?raw';
// Los dos escenarios del benchmark viajan en el bundle por la misma razón que el modelo: son lo
// único que la app trae de serie, y con ellos «cambiar de escenario» ya es una acción real de la
// UI (aceptación de LILA-064). Abrir escenarios propios es LILA-061.
import asIsJson from '../../../examples/pedido/as-is.scenario.json';
import toBeJson from '../../../examples/pedido/to-be-3-cajeros.scenario.json';
import 'bpmn-js/dist/assets/diagram-js.css';
import 'bpmn-js/dist/assets/bpmn-js.css';
import 'bpmn-js/dist/assets/bpmn-font/css/bpmn.css';
import './theme/tokens.css';
import './app.css';
import './theme/montana.css';
import { confirmarEdicionEnCurso, useBorradorPendiente } from './edicionEnCurso';
import { abrirReporte } from './reportarProblema';
import { storageKey } from './channel';

/** `file` (LILA-072): el `.bpmn` pulsado, cuando no es el `model.bpmn` de la carpeta. */
type ProjectAction = 'new' | 'open' | 'openFile' | 'bpmn' | { readonly recent: string; readonly file?: string } | { readonly ejemplo: EjemploId }
  // #572: a `.lila` the installed PWA was launched with (`window.launchQueue`).
  | { readonly lanzado: FileSystemFileHandle };

/** `window.launchQueue` (Chromium, installed PWA with `file_handlers`); not in TypeScript's DOM lib. */
interface LaunchQueue {
  setConsumer(consumer: (params: { readonly files: readonly FileSystemHandle[] }) => void): void;
}

/**
 * Nombre del cuello de botella principal para el panel derecho (#226): antes se enseñaba el id
 * BPMN en crudo (`Task_Preparar`), que no es lo que el usuario ve en el lienzo. El id se añade
 * entre paréntesis solo cuando aporta algo —tareas sin nombre, o ids sanitizados por el motor—,
 * porque sigue siendo la única clave (regla 5 de BACKLOG.md). `undefined` = no hubo cuellos.
 */
function nombreDeCuello(id: string | undefined, ir: ProcessIR | null, avanzado: boolean): string | undefined {
  const S = strings();
  if (id === undefined) return undefined;
  const nombre = ir?.nodes[id]?.name;
  if (nombre === undefined || nombre.trim() === '' || nombre === id) return id;
  // #447: the id is noise for a student; «Advanced» brings it back.
  return avanzado ? S.app.nombreDeCuello(nombre, id) : nombre;
}

/** Temas integrados, servidos como JSON estáticos (`vite.config.ts`): editar y recargar cambia la UI. */
/** Sus ids son los mismos en todos los idiomas —lo garantiza `Strings`—; su rótulo, no. */
const temaIds = (): TemaId[] => Object.keys(strings().app.temas) as TemaId[];

/**
 * Preferencias de apariencia (LILA-113). Con puente van a `<userData>/estado.json`
 * (`readSettings`/`writeSettings`); sin él, a `localStorage`. Son excluyentes: el puente manda
 * cuando existe.
 *
 * Hasta ahora era `localStorage` en las dos modalidades, con el argumento de que `lila://` es un
 * esquema con origen propio y por tanto tiene su propio almacén. Sigue siendo verdad, pero el
 * almacén está dentro del perfil de Chromium de la app: no se ve desde fuera, no se copia a otra
 * máquina y desaparece si se limpian los datos del sitio. La ventana y los recientes ya viven en
 * `estado.json`; la apariencia es del mismo tipo de dato y estaba en otro sitio sin motivo.
 *
 * Leer es asíncrono porque en escritorio es una llamada IPC. Nunca rechaza: sin preferencias
 * legibles se arranca con las de fábrica, que es peor que recordar y mejor que no arrancar.
 */
async function preferencias(): Promise<Ajustes> {
  const puente = window.lila;
  // `try`, no `.catch`: cubre también el puente que no trae `readSettings` —un preload viejo junto
  // a un renderer nuevo—. Si esto rechazara, el `then` del efecto que lo llama no lo recoge y
  // `tema` se quedaría en `undefined` para siempre, o sea sin lienzo (QA de #275).
  if (puente !== undefined) { try { return await puente.readSettings(); } catch { return {}; } }
  try {
    const tema = localStorage.getItem(storageKey('tema'));
    const densidad = localStorage.getItem(storageKey('densidad'));
    const idioma = localStorage.getItem(storageKey('idioma'));
    // Empty or blank is "never saved" (320 by default), not 0 clamped up to 300 (QA of #390).
    const panelAncho = Number(localStorage.getItem(storageKey('panelAncho'))?.trim() || NaN);
    // Left column widths (#406), same "blank is never saved" rule.
    const paletaAncho = Number(localStorage.getItem(storageKey('paletaAncho'))?.trim() || NaN);
    const railAncho = Number(localStorage.getItem(storageKey('railAncho'))?.trim() || NaN);
    // Height of the Simulate dock (#394), same rule.
    const dockAlto = Number(localStorage.getItem(storageKey('dockAlto'))?.trim() || NaN);
    // «Advanced» (#447): '1' or absent, like `lila.paleta`; anything else reads as off.
    const avanzado = localStorage.getItem(storageKey('avanzado')) === '1';
    // Los temas del usuario (LILA-114) van en su propia clave, y en escritorio en `ajustes.temas`:
    // es una lista, no un texto, así que aquí se guarda serializada. `saneaTemas` valida lo que
    // salga de cualquiera de los dos sitios, que son igual de ajenos.
    //
    // Su `try` es aparte del de las otras dos preferencias (QA de #277): `lila.temas` es lo único
    // que pasa por `JSON.parse`, y un valor corrupto ahí se llevaba por delante el tema elegido y
    // la densidad, que son texto y no pueden romperse.
    let temas: unknown = null;
    try { temas = JSON.parse(localStorage.getItem(storageKey('temas')) ?? 'null'); } catch { /* lista ilegible: se pierde solo ella */ }
    // Following the system scheme (#472): two flags stored as '1'/'0' and the two theme slots.
    const seguirSistema = localStorage.getItem(storageKey('seguirSistema'));
    const ranuraClara = localStorage.getItem(storageKey('temaClaro'));
    const ranuraOscura = localStorage.getItem(storageKey('temaOscuro'));
    const avisoSeguirSistema = localStorage.getItem(storageKey('avisoSeguirSistema'));
    // Geometry of the detached scenario window (design 2c): same reasoning, its own `try`.
    let ventana: unknown = null;
    try { ventana = JSON.parse(localStorage.getItem(storageKey('ventanaEscenario')) ?? 'null'); } catch { /* se pierde solo ella */ }
    // And of the detached Results window (#395).
    let ventanaResultados: unknown = null;
    try { ventanaResultados = JSON.parse(localStorage.getItem(storageKey('ventanaResultados')) ?? 'null'); } catch { /* only this one is lost */ }
    // Per-mode panel visibility (#412): its own `try` too; `sanearPaneles` checks the shape.
    let paneles: unknown = null;
    try { paneles = JSON.parse(localStorage.getItem(storageKey('paneles')) ?? 'null'); } catch { /* only this one is lost */ }
    return {
      ...(tema === null ? {} : { tema }),
      ...(densidad === null ? {} : { densidad }),
      ...(idioma === null ? {} : { idioma }),
      ...(Number.isFinite(panelAncho) ? { panelAncho } : {}),
      ...(Number.isFinite(paletaAncho) ? { paletaAncho } : {}),
      ...(Number.isFinite(railAncho) ? { railAncho } : {}),
      ...(Number.isFinite(dockAlto) ? { dockAlto } : {}),
      ...(avanzado ? { avanzado } : {}),
      ...(paneles === null ? {} : { paneles: paneles as NonNullable<Ajustes['paneles']> }),
      ...(temas === null ? {} : { temas: temas as readonly TemaGuardado[] }),
      ...(seguirSistema === null ? {} : { seguirSistema: seguirSistema !== '0' }),
      ...(ranuraClara === null ? {} : { temaClaro: ranuraClara }),
      ...(ranuraOscura === null ? {} : { temaOscuro: ranuraOscura }),
      ...(avisoSeguirSistema === null ? {} : { avisoSeguirSistema: avisoSeguirSistema === '1' }),
      ...(geometriaValida(ventana) ? { ventanaEscenario: ventana } : {}),
      ...(geometriaValida(ventanaResultados) ? { ventanaResultados } : {}),
    };
  } catch { return {}; }
}
/** Guarda solo lo que cambia; el puente fusiona con lo que ya hubiera (ver `bridge.ts`). */
function recordar(ajustes: Ajustes): void {
  const puente = window.lila;
  if (puente !== undefined) {
    // Que no se pueda escribir la preferencia no puede tumbar la app ni ensuciar la consola del
    // smoke: como mucho, la próxima vez arranca con el tema anterior. El `try` cubre el puente que
    // no trae `writeSettings` —si lanzara, lo haría dentro de un efecto y se llevaría el árbol—.
    try { void puente.writeSettings(ajustes).catch(() => {}); } catch { /* puente sin el método */ }
    return;
  }
  try {
    if (ajustes.tema !== undefined) localStorage.setItem(storageKey('tema'), ajustes.tema);
    if (ajustes.densidad !== undefined) localStorage.setItem(storageKey('densidad'), ajustes.densidad);
    if (ajustes.idioma !== undefined) localStorage.setItem(storageKey('idioma'), ajustes.idioma);
    if (ajustes.temas !== undefined) localStorage.setItem(storageKey('temas'), JSON.stringify(ajustes.temas));
    if (ajustes.seguirSistema !== undefined) localStorage.setItem(storageKey('seguirSistema'), ajustes.seguirSistema ? '1' : '0');
    if (ajustes.temaClaro !== undefined) localStorage.setItem(storageKey('temaClaro'), ajustes.temaClaro);
    if (ajustes.temaOscuro !== undefined) localStorage.setItem(storageKey('temaOscuro'), ajustes.temaOscuro);
    if (ajustes.avisoSeguirSistema !== undefined) localStorage.setItem(storageKey('avisoSeguirSistema'), ajustes.avisoSeguirSistema ? '1' : '0');
    if (ajustes.panelAncho !== undefined) localStorage.setItem(storageKey('panelAncho'), String(ajustes.panelAncho));
    if (ajustes.paletaAncho !== undefined) localStorage.setItem(storageKey('paletaAncho'), String(ajustes.paletaAncho));
    if (ajustes.railAncho !== undefined) localStorage.setItem(storageKey('railAncho'), String(ajustes.railAncho));
    if (ajustes.dockAlto !== undefined) localStorage.setItem(storageKey('dockAlto'), String(ajustes.dockAlto));
    if (ajustes.paneles !== undefined) localStorage.setItem(storageKey('paneles'), JSON.stringify(ajustes.paneles));
    if (ajustes.ventanaEscenario !== undefined) localStorage.setItem(storageKey('ventanaEscenario'), JSON.stringify(ajustes.ventanaEscenario));
    if (ajustes.ventanaResultados !== undefined) localStorage.setItem(storageKey('ventanaResultados'), JSON.stringify(ajustes.ventanaResultados));
    if (ajustes.avanzado === true) localStorage.setItem(storageKey('avanzado'), '1');
    else if (ajustes.avanzado === false) localStorage.removeItem(storageKey('avanzado'));
  } catch { /* sin almacenamiento (modo privado): no persiste, no rompe */ }
}
/** Each system scheme's Lila theme: the slots' defaults (#472). */
const RANURAS_DEFECTO: Ranuras = { claro: 'lila-light', oscuro: 'lila-dark' };
/**
 * The theme slots saved before (#472), or, when none was ever saved, the one-time migration of the
 * old single `tema`: nothing or a Lila theme gives the Lila defaults, any other theme goes into
 * both slots, so whoever had picked Akira sees no change until they pick a second theme. Both
 * slots are always written together (`guardarRanuras`), so this runs until the first write only.
 */
function ranurasGuardadas(ajustes: Ajustes): Ranuras {
  const { tema } = ajustes;
  if (ajustes.temaClaro !== undefined || ajustes.temaOscuro !== undefined) {
    return { claro: ajustes.temaClaro ?? RANURAS_DEFECTO.claro, oscuro: ajustes.temaOscuro ?? RANURAS_DEFECTO.oscuro };
  }
  if (tema === undefined || tema === '' || tema === 'lila-light' || tema === 'lila-dark') return RANURAS_DEFECTO;
  return { claro: tema, oscuro: tema };
}
/** El valor guardado, si sigue siendo uno de los válidos; si no, el de fábrica. */
function valido<T extends string>(valor: string | undefined, validas: readonly T[], porDefecto: T): T {
  return validas.includes(valor as T) ? (valor as T) : porDefecto;
}
/**
 * Si el tema se lee claro (letra oscura sobre fondo claro) — Papel, Tieso y Montana lo son hoy,
 * Eva-01 y Akira no. Decide qué `color-scheme` llevan los controles nativos (diseño 2d): sin
 * eso el `<select>` pinta sus `<option>` y el selector de fecha con los colores que trae por
 * fábrica el navegador, que son los de un tema oscuro, y salen ilegibles sobre uno claro.
 *
 * Ningún tema trae una marca «soy claro» (`docs/THEMES.md`) — ninguno la necesitaba antes de
 * esto—, así que se calcula del mismo `bg.base` que ya trae cada uno, con la misma caída a
 * Eva-01 que usa `aplicarTema` para el token que falte.
 * ponytail: umbral de luminancia relativa, no la fórmula de contraste completa — alcanza para
 * decidir claro/oscuro, no para medir accesibilidad.
 */
export function temaClaro(t: Theme | null | undefined): boolean {
  const crudo = (t?.tokens?.['bg.base'] ?? '#12101A').replace('#', '');
  // `#RGB`, `#RRGGBB` o `#RRGGBBAA` son los tres formatos válidos (`theme/temas.ts`, `HEX`); un
  // `#RGB` corto se expande antes de leerlo (QA de la ronda 1 de #392: sin esto, `#fff` no casaba
  // con la expresión de 6 dígitos de abajo y `temaClaro` lo daba por oscuro).
  const seis = crudo.length === 3 ? [...crudo].map((c) => c + c).join('') : crudo;
  const hex = /^([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})/.exec(seis);
  if (hex === null) return false;
  const canal = (i: number): number => Number.parseInt(hex[i] ?? '00', 16) / 255;
  return 0.2126 * canal(1) + 0.7152 * canal(2) + 0.0722 * canal(3) > 0.5;
}

/**
 * Aplica el tema y borra las variables en línea que el anterior dejó puestas y este no trae. Sin
 * eso, `docs/THEMES.md` mentía: un tema parcial (legal, y lo que sale de «Importar») heredaba en
 * silencio los tokens del que estuviera puesto, así que el mismo archivo se veía distinto según lo
 * que hubiera antes. Se borra **después** de escribir, no antes, para no perder la otra garantía
 * de `applyTheme`: un tema malo lanza sin tocar nada y deja el anterior intacto.
 */
function aplicarTema(t: Theme): void {
  applyTheme(t);
  const raiz = document.documentElement;
  for (const token of TOKEN_NAMES) if (t.tokens[token] === undefined) raiz.style.removeProperty(tokenToCssVar(token));
}

async function cargarTema(id: TemaId): Promise<Theme> {
  const S = strings();
  const r = await fetch(`./${id}.json`);
  if (!r.ok) throw new Error(S.app.errorTemaHttp(r.status));
  return r.json() as Promise<Theme>;
}

/**
 * Shortcut text for a tooltip, from the one map (#413): ` (⌘S)` on Mac, ` (Ctrl+S)` elsewhere.
 * `soloDesktop` entries are announced only inside Electron: the browser keeps ⌘N, ⌘, and ⌘1…⌘6.
 */
const DESKTOP = typeof window !== 'undefined' && typeof window.lila !== 'undefined';
/** Desktop autosave (#459): the recovery copy is written this long after the last change. */
const AUTOGUARDADO_MS = 5000;
function atajo(id: AtajoId): string {
  const a = atajoPorId(id);
  return a.soloDesktop && !DESKTOP ? '' : tooltip(a, MAC);
}
/** Where a key without ⌘/Ctrl is somebody's typing, not a shortcut. */
const CAMPO = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
/** A modal dialog or the welcome screen is up: no shortcut reaches what is behind it. */
const bloqueado = (): boolean => document.querySelector('dialog[open], .bienvenida, .karaoke') !== null;
/** An open dropdown of the bar takes Esc for itself: it closes on it (QA of #436, M2). */
const menuAbierto = (): boolean => document.querySelector('.menu-archivo[open], .menu-vista[open]') !== null;

/**
 * Los servicios del lienzo para la paleta (LILA-207). El getter de `Modelador` lanza mientras no
 * haya un BPMN abierto; devolver `null` deja la paleta pintada pero inerte en vez de tumbar el
 * render.
 */
function serviciosDe(modelador: Modelador | null): Servicios | null {
  try { return modelador?.servicios ?? null; } catch { return null; }
}

/** Right panel width limits, in px (design 2a, `docs/design/COMPARACION-2026-09-07.md`). */
const PANEL_MIN = 300;
const PANEL_MAX = 520;
const limitar = (px: number, min: number, max: number): number => Math.min(max, Math.max(min, Math.round(px)));
const anchoPanel = (px: number): number => limitar(px, PANEL_MIN, PANEL_MAX);
/** Left column width limits (#406): the shape palette in Model. */
const PALETA_MIN = 180;
const PALETA_MAX = 360;
/** Height limits of the results table (the Simulate dock of #394), in px, and the height it starts with. */
const DOCK_MIN = 120;
const DOCK_MAX = 640;
const DOCK_ALTO = 240;
/**
 * What the dock leaves to the rest of the window (QA of #394): the top bar, the diagram tabs, the
 * status bar and a canvas of at least ~160 px. The dock's ceiling is the window height minus this,
 * never more than `DOCK_MAX` nor less than `DOCK_MIN`.
 */
const DOCK_RESERVA = 360;
const dockMax = (altoVentana: number): number => Math.max(DOCK_MIN, Math.min(DOCK_MAX, altoVentana - DOCK_RESERVA));
/** Width of the compact palette, and the drag width under which the palette snaps to it (#406). */
const PALETA_COMPACTA = 48;
const PALETA_SALTO = 114;

/**
 * The regions that can be hidden, per mode (#412). `REGIONES` are the four with a toggle in the top
 * bar; `dock` is the results table under the Results map (Lote M), collapsed with its ▾ button,
 * ⌘J, its divider or the command palette.
 */
type Region = 'izquierda' | 'derecha' | 'diagramas' | 'estado' | 'dock';
const REGIONES: readonly Region[] = ['izquierda', 'derecha', 'diagramas', 'estado'];
type Paneles = Record<ModoId, Record<Region, boolean>>;
/** Modes that draw a left column: the palette in Model (the Simulate rail became «Scenario ▾», Lote M). */
const conIzquierda = (modo: ModoId): boolean => modo === 'modelar';
/**
 * Saved visibility, trimmed to the known modes and regions: anything missing or not a boolean is
 * visible, so a corrupt or older value can only show a panel, never lose one.
 */
function sanearPaneles(valor: unknown): Paneles {
  const guardado = (valor !== null && typeof valor === 'object' ? valor : {}) as Record<string, unknown>;
  return Object.fromEntries(MODO_IDS.map((modo) => {
    const entrada = (guardado[modo] !== null && typeof guardado[modo] === 'object' ? guardado[modo] : {}) as Record<string, unknown>;
    return [modo, Object.fromEntries([...REGIONES, 'dock'].map((r) => [r, typeof entrada[r] === 'boolean' ? entrada[r] : true]))];
  })) as Paneles;
}
/** Ids of the regions, for `aria-controls` on their toggles. */
const ID_REGION: Record<Region, string> = { izquierda: 'region-izquierda', derecha: 'region-derecha', diagramas: 'region-diagramas', estado: 'region-estado', dock: 'region-dock' };
/**
 * Toggle icon (#412): the window frame with the region it stands for as a rectangle, filled
 * while shown (`app.css`). Square corners, like the rest of the system.
 */
const RECT_REGION: Record<Region, { x: number; y: number; width: number; height: number }> = {
  izquierda: { x: 3, y: 3, width: 3, height: 7 },
  derecha: { x: 10, y: 3, width: 3, height: 7 },
  diagramas: { x: 6, y: 10, width: 4, height: 1.5 },
  estado: { x: 3, y: 11.5, width: 10, height: 1.5 },
  dock: { x: 6, y: 8, width: 4, height: 2 },
};
function IconoRegion({ region }: { region: Region | null }): React.JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true">
      <rect x="2.5" y="2.5" width="11" height="11" />
      {region === null
        ? REGIONES.map((r) => <rect key={r} className="region" {...RECT_REGION[r]} />)
        : <rect className="region" {...RECT_REGION[region]} />}
    </svg>
  );
}
/** The align and distribute entries of the shortcut map and what each asks bpmn-js (#453). */
const ALINEACIONES = {
  alinearIzquierda: 'left', alinearCentro: 'center', alinearDerecha: 'right',
  alinearArriba: 'top', alinearMedio: 'middle', alinearAbajo: 'bottom',
  distribuirHorizontal: 'horizontal', distribuirVertical: 'vertical',
} as const satisfies Record<string, Alineacion>;
type AtajoAlinear = keyof typeof ALINEACIONES;
const ALINEAR_IDS = Object.keys(ALINEACIONES) as AtajoAlinear[];
/** A guide line plus the shapes on it, per alignment (24×24). */
const TRAZO_ALINEAR: Record<Alineacion, [string, ...[number, number, number, number][]]> = {
  left: ['M4 3v18', [4, 6, 14, 4], [4, 14, 9, 4]],
  center: ['M12 3v18', [5, 6, 14, 4], [7.5, 14, 9, 4]],
  right: ['M20 3v18', [6, 6, 14, 4], [11, 14, 9, 4]],
  top: ['M3 4h18', [6, 4, 4, 14], [14, 4, 4, 9]],
  middle: ['M3 12h18', [6, 5, 4, 14], [14, 7.5, 4, 9]],
  bottom: ['M3 20h18', [6, 6, 4, 14], [14, 11, 4, 9]],
  horizontal: ['M3 3v18M21 3v18', [7, 7, 3, 10], [14, 7, 3, 10]],
  vertical: ['M3 3h18M3 21h18', [7, 7, 10, 3], [7, 14, 10, 3]],
};
function IconoAlinear({ tipo }: { tipo: Alineacion }): React.JSX.Element {
  const [linea, ...cajas] = TRAZO_ALINEAR[tipo];
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d={linea} />
      {cajas.map(([x, y, width, height]) => <rect key={`${x},${y}`} x={x} y={y} width={width} height={height} />)}
    </svg>
  );
}
/** Focus the toggle of `region` that is on screen: the button group or, when narrow, the «View» menu. */
function enfocarToggle(region: Region): void {
  // The dock's divider is what brings it back (QA of #394): the focus waits there.
  if (region === 'dock') { document.querySelector<HTMLElement>('.divisor-dock')?.focus(); return; }
  const boton = document.querySelector<HTMLElement>(`.vista-grupo [data-region="${region}"]`);
  if (boton !== null && boton.offsetParent !== null) boton.focus();
  else document.querySelector<HTMLElement>('.menu-vista > summary')?.focus();
}

/** Id del benchmark que trae la app de serie; cualquier otro se elige al vuelo (ver `abrir`). */
const PROCESO_INICIAL = 'pedido';

/** Escenarios de la sesión, por nombre de archivo (el que resuelve `extends`). */
type Escenarios = Readonly<Record<string, Record<string, unknown>>>;

/** Los dos del benchmark; el panel de escenario (LILA-061) añade copias a este mismo mapa. */
const ESCENARIOS_INICIALES: Escenarios = {
  'as-is.scenario.json': asIsJson as Record<string, unknown>,
  'to-be-3-cajeros.scenario.json': toBeJson as Record<string, unknown>,
};

/** Etiqueta del selector: el `name` del escenario, que es lo que también imprime la CLI. */
function etiquetaEscenario(archivo: string, escenarios: Escenarios): string {
  const nombre = escenarios[archivo]?.['name'];
  return typeof nombre === 'string' ? nombre : archivo;
}

/**
 * El escenario activo con `extends` ya aplicado, que es lo que valida el lint (§ 6 de
 * `docs/SCENARIO_FORMAT.md`) y lo mismo que resuelve el panel de escenario. Con la cadena rota
 * se lintea el delta tal cual y el fallo de la herencia cuenta como un error más, igual que en el panel;
 * dejar los chips en blanco escondería el resto de los problemas.
 */
function escenarioResuelto(archivo: string, escenarios: Escenarios): { resuelto: unknown; error: string | null } {
  const S = strings();
  try {
    return { error: null, resuelto: resolveExtends(archivo, (ruta) => {
      const encontrado = escenarios[ruta];
      if (encontrado === undefined) throw new Error(S.app.errorEscenarioDesconocido(ruta));
      return encontrado;
    }, getLocale()) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), resuelto: escenarios[archivo] ?? {} };
  }
}

/**
 * Semilla que se usaría al simular, para la barra de estado (`docs/design/01-modelar-1440.png`).
 * Sale del escenario **resuelto**: `to-be-3-cajeros` no declara `run`, lo hereda por `extends`,
 * y `resolveExtends` es la misma función con la que `prepareSimulation` arma la corrida. Si el
 * escenario está a medio editar y no resuelve, la barra enseña «—» en vez de romperse.
 */
function semillaEscenario(archivo: string, escenarios: Escenarios): string {
  const S = strings();
  try {
    const run = resolveExtends(archivo, (p) => escenarios[p] ?? {})['run'] as { seed?: unknown } | undefined;
    return run?.seed === undefined ? S.app.sinValor : String(run.seed);
  } catch { return S.app.sinValor; }
}

/** Fase de la simulación, para lo que enseña el panel derecho. */
type EstadoSim =
  | { tipo: 'inactivo' }
  | { tipo: 'simulando'; progreso: SimulationProgress | null }
  | { tipo: 'error'; mensaje: string };

/**
 * What the Compare mode showed (`CompareView`: every scenario with a current run, the reference
 * first) plus the summary line of each run, inside Compare's disclosure. Its own component so the
 * comparison is only computed when it is drawn.
 */
function DetalleComparar({ ir, runs, escenarios, locale }: { ir: ProcessIR; runs: readonly StoredRun[]; escenarios: Escenarios; locale: Locale }): React.JSX.Element {
  const S = useStrings();
  const resuelto = (r: StoredRun): ResolvedScenario => r.inputs.scenario as unknown as ResolvedScenario;
  return <>
    <CompareView ir={ir} comparison={compare(runs.map((r) => r.result), { locale })}
      entries={runs.map((r) => ({ result: r.result, scenario: resuelto(r) }))}
      runs={runs.map((r) => runMetaFrom(etiquetaEscenario(r.scenarioName, escenarios), resuelto(r), r.result))}
      scenarioNames={runs.map((r) => etiquetaEscenario(r.scenarioName, escenarios))}
      seriesSlots={runs.map((r) => Object.keys(escenarios).indexOf(r.scenarioName))}
      baseTimeUnit={resuelto(runs[0]!).run.baseTimeUnit ?? 's'} />
    {runs.map((run) => <p key={run.id} className="c5-nota">{S.app.corridaResumen(
      etiquetaEscenario(run.scenarioName, escenarios),
      run.inputs.modelRevision,
      run.inputs.scenarioRevision,
      String((run.inputs.scenario.run as Record<string, unknown>).seed ?? 1),
      String((run.inputs.scenario.run as Record<string, unknown>).currency ?? ''),
    )}</p>)}
  </>;
}

/** A card over the Results map: running, the run failed, or nothing simulated yet (design 05). */
function Tarjeta({ tono, kicker, titulo, texto, children, lila = false }: { tono: 'acento' | 'error'; kicker: string; titulo: string; texto?: string | undefined; children?: React.ReactNode; lila?: boolean }): React.JSX.Element {
  return (
    <div className="c5-tarjeta-fondo">
      <div role="status" className={`c5-tarjeta ${tono}`}>
        <div className="c5-tarjeta-cabeza">
          {lila && <img src={`${import.meta.env.BASE_URL}branding/lila-transparent.png`} alt="" aria-hidden="true" width="48" height="48" />}
          <div><span className="c5-kicker">{kicker}</span><strong className="c5-tarjeta-titulo">{titulo}</strong></div>
        </div>
        {texto !== undefined && <p>{texto}</p>}
        {children !== undefined && <div className="c5-tarjeta-acciones">{children}</div>}
      </div>
    </div>
  );
}

/** #554: a held key's repeats do not click the Run/Cancel button again once it has swapped. */
function sinAutorepeticion(e: React.KeyboardEvent): void {
  if (e.repeat) e.preventDefault();
}

export function App({ store, bpmnFilesEnabled = true }: { store: ProjectStore; bpmnFilesEnabled?: boolean }): React.JSX.Element {
  const S = useStrings();
  const [modelador, setModelador] = useState<Modelador | null>(null);
  // Re-render on every selection change: the align group (#453) counts the selected shapes.
  const [, setCambioSeleccion] = useState(0);
  useEffect(() => modelador?.suscribir(['selection.changed'], () => setCambioSeleccion((n) => n + 1)), [modelador]);
  const alineable = modelador?.alineable?.() ?? { alinear: false, distribuir: false };
  /** Whether an align entry would move anything: only in Model, the one mode that edits the layout. */
  const puedeAlinear = (id: AtajoAlinear): boolean => modo === 'modelar' && alineable[id.startsWith('distribuir') ? 'distribuir' : 'alinear'];
  useEffect(() => { if (modelador !== null) finishStartup(); }, [modelador]);
  // Lote M, C2: a click on a lane's name in the Resources step picks it (carrilClic.ts), and the
  // panel lists the lanes in their visual order with their names.
  useEffect(() => (modelador === null ? undefined : aplicarCarriles(modelador)), [modelador]);
  // Lote M, C7: the Resources hint names lanes only when there are some to click (C2); a pool never.
  const hayCarriles = (useCarriles()?.length ?? 0) > 0;
  const [estado, setEstado] = useState<EstadoLienzo>({
    zoom: 1,
    elementos: 0,
    avisos: 0,
    perdidas: [],
    refsRotas: [],
    error: null,
  });
  useEffect(() => { if (modelador === null && estado.error !== null) failStartup(); }, [modelador, estado.error]);
  const [procesoId, setProcesoId] = useState(PROCESO_INICIAL);
  const [projectId, setProjectId] = useState('demo-pedido');
  const [projectName, setProjectName] = useState<string>(S.app.proyectoDemo);
  const [savedToken, setSavedToken] = useState(changeToken('demo-pedido', 0, {}, []));
  const [projectProblems, setProjectProblems] = useState<NonNullable<ProjectDocument['problems']>>([]);
  /**
   * The processes of a repository (ADR-029, #498), `[]` for a one-process project. The active
   * one's entry is only the snapshot of when it was loaded or last left: its live content is the
   * canvas and the scenario/run state below, and `procesoActual()` is what reads it back.
   */
  const [procesos, setProcesos] = useState<ProcessDocument[]>([]);
  const [activo, setActivo] = useState(0);
  /**
   * Slugs a new process must not take (QA of #511): the ones deleted in this session and the
   * folders under `processes/` the store knows are on disk. A deleted process's folder stays, and a
   * new process in it would read the old scenarios and runs back.
   */
  const slugsBorrados = useRef(new Set<string>());
  const slugsOcupados = (): string[] => [...(adapter?.occupiedSlugs?.() ?? []), ...slugsBorrados.current];
  /** The slugs the project lists on disk, as last opened or saved: `processes/<slug>/` of its own (#517). */
  const slugsEnDisco = useRef(new Set<string>());
  /** #461: the slug of the process a call activity was opened from, for «Back to …». */
  const [origen, setOrigen] = useState<string | null>(null);
  /** #461: a double-click on a call activity that calls nothing here; a notice, not an error. */
  const [avisoLlamada, setAvisoLlamada] = useState<string | null>(null);
  /** Diagrama suelto: un `.bpmn` abierto en una carpeta que no es un proyecto (LILA-072). */
  const [suelto, setSuelto] = useState(false);
  const [ioError, setIoError] = useState<string | null>(null);
  const [ioBusy, setIoBusy] = useState(false);
  /** The file lock (#522): the operation that holds it, taken and released only through `tomarIoLock`. */
  const ioLock = useRef<object | null>(null);
  /**
   * Takes the file lock for one operation (#535), or returns `null` when another one holds it. The
   * check and the take are one synchronous step, so an operation that awaits anything first (the
   * loss dialog) calls this after that await, never before: two operations started in the same JS
   * task would otherwise both pass the check. The release it returns frees the lock only while this
   * operation still holds it.
   */
  function tomarIoLock(): (() => void) | null {
    if (ioLock.current !== null) return null;
    const propio = {};
    ioLock.current = propio; setIoBusy(true);
    return () => { if (ioLock.current === propio) { ioLock.current = null; setIoBusy(false); } };
  }
  // A «still running» notice (#533) is only true while the lock is held: it goes once it is released (#537).
  useEffect(() => {
    if (!ioBusy) setIoError((e) => (e === S.app.exportacionOcupada || e === S.app.guardadoOcupado ? null : e));
  }, [ioBusy]);
  /**
   * Slug of the process on the canvas (#522), set the moment `modelador.abrir` swaps it — before
   * the render that updates `procesos`/`activo`. A handler from an older render sees them differ.
   */
  const procesoEnLienzo = useRef<string | undefined>(undefined);
  const [pendingAction, setPendingAction] = useState<ProjectAction | null>(null);
  /**
   * Bienvenida de escritorio (artboard 08): se enciende cuando el arranque no trae nada que
   * abrir por doble clic (`pendingOpenPath` → null) y la apaga `activate()`. En el navegador no
   * hay `window.lila`, así que nunca sale; lo que ve Pages no cambia.
   */
  const [bienvenida, setBienvenida] = useState(false);
  const [paletaAbierta, setPaletaAbierta] = useState(false);
  const [recientes, setRecientes] = useState<readonly Recent[]>([]);
  /** Recents for the desktop File dropdown (#411): fetched again every time it opens
   * (`alternarMenuArchivo`) instead of reusing `recientes` (that one is only for the welcome
   * screen), so opening one and reopening the menu shows the up-to-date list regardless of when
   * the welcome screen last ran. */
  const [recientesMenu, setRecientesMenu] = useState<readonly Recent[]>([]);
  const cerrarMenuFuera = useRef<{ menu: HTMLDetailsElement; cerrar: (e: PointerEvent) => void } | null>(null);
  /** `.bpmn` que llegó antes de que el lienzo estuviera listo; lo abre `abrirRuta` (LILA-072). */
  const rutaPendiente = useRef<OpenPathRequest | null>(null);
  /** #572: the same for a `.lila` the installed PWA was launched with; `abrirLanzado` opens it. */
  const lanzadoPendiente = useRef<FileSystemFileHandle | null>(null);
  const replaceDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (pendingAction !== null && !replaceDialog.current?.open) replaceDialog.current?.showModal();
  }, [pendingAction]);
  // Decisión de escribir a pesar de la pérdida (LILA-192). Es estado de React y no un
  // `window.confirm` porque el diálogo tiene que verse, leerse y probarse como el resto de la app.
  // El estado es el verbo de la acción que espera respuesta —exportar o guardar—, y el `resolve`
  // de esa espera vive en la ref: así ambas pasan por el mismo diálogo y ninguna escribe sin el sí.
  const [confirmarPerdida, setConfirmarPerdida] = useState<VerboPerdida | null>(null);
  const respuestaPerdida = useRef<((acepta: boolean) => void) | null>(null);
  const exportDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (confirmarPerdida !== null && !exportDialog.current?.open) exportDialog.current?.showModal();
  }, [confirmarPerdida]);
  const [baseId, setBaseId] = useState('as-is.scenario.json');
  const adapter = projectStore(store);
  const [modo, setModo] = useState<ModoId>('modelar');
  const [revision, setRevision] = useState(0);
  const revisionRef = useRef(0);
  /**
   * #431: an edit is not settled until its deferred reparse and the #420 seeding it triggers have
   * landed; a Run pressed before that waits (`ejecutarPendiente`) instead of running without the
   * seeds and being cancelled by them a moment later. The ref is what Run reads: it is set in the
   * canvas's own event, before React renders the edit; the state is what wakes the waiting Run.
   */
  const [reparseando, setReparseandoEstado] = useState(false);
  const reparseandoRef = useRef(false);
  const setReparseando = (valor: boolean): void => { reparseandoRef.current = valor; setReparseandoEstado(valor); };
  const [ejecutarPendiente, setEjecutarPendiente] = useState(false);
  const [runs, setRuns] = useState<StoredRun[]>([]);
  const [scenarioRevisions, setScenarioRevisions] = useState<Record<string, number>>({});
  const [archivo, setArchivo] = useState('model.bpmn');
  /** What a scenario's `model` may name (#610): the project's `model.bpmn`, or the loose file on the canvas. */
  const modelosDeEscenarios = suelto && archivo !== 'model.bpmn' ? ['model.bpmn', archivo] : 'model.bpmn';
  const [pestana, setPestana] = useState<PestanaId>('propiedades');
  // El lienzo no se monta hasta que el tema está resuelto: bpmn-js lee los colores de las
  // figuras de los tokens al montar (ver Modeler.tsx). `tema === undefined` es "todavía no se
  // sabe"; `null`, "no se pudo cargar, seguimos con los valores por defecto de tokens.css".
  // A partir de ahí ya no se remonta nunca: cambiar de tema es `modelador.repintar()`.
  const [tema, setTema] = useState<Theme | null | undefined>(undefined);
  const [avisoTema, setAvisoTema] = useState<string | null>(null);
  /** #539: the open project changed on disk while there were unsaved changes; asks Reload / Keep mine. */
  const [cambioExterno, setCambioExterno] = useState(false);
  // Estos dos arrancan de fábrica y los pisa el primer efecto con lo que devuelva `preferencias()`:
  // en escritorio están en `userData` y leerlos es IPC, o sea asíncrono. Es el mismo instante en el
  // que `tema` deja de ser `undefined`, así que el lienzo nunca llega a ver el valor provisional.
  const [decoratedTheme, setDecoratedTheme] = useState<string | undefined>();
  const [temaId, setTemaId] = useState<string>(temaPorDefecto);
  /** Temas creados por el usuario en Ajustes → Apariencia (LILA-114). */
  const [temas, setTemas] = useState<readonly TemaGuardado[]>([]);
  /**
   * Follow the system's light/dark scheme (#472), on by default: the applied theme is the slot of
   * the current scheme, and `temaId` is only frozen as an explicit choice when this is off.
   * `ranurasRef` mirrors `ranuras` because deleting a user theme rewrites the slots and then selects
   * in the same tick, before React re-renders (same trick as `panelesRef`).
   */
  const [seguir, setSeguir] = useState(true);
  const [ranuras, setRanuras] = useState<Ranuras>(RANURAS_DEFECTO);
  const ranurasRef = useRef<Ranuras>(RANURAS_DEFECTO);
  /** The one-time prompt of the first automatic switch (#472): `anterior` is what «Turn off» restores. */
  const avisoVisto = useRef(false);
  const [avisoSistema, setAvisoSistema] = useState<{ anterior: string; oscuro: boolean } | null>(null);
  const avisoDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (avisoSistema !== null && !avisoDialog.current?.open) avisoDialog.current?.showModal();
  }, [avisoSistema]);
  const [densidad, setDensidad] = useState<Densidad>('normal');
  /** Settings → General → «Advanced» (#447): show BPMN ids next to names. Off by default. */
  const [avanzado, setAvanzado] = useState(false);
  /** Width of the right panel (design 2a); the divider drags it and `recordar` keeps it. */
  const [panelAncho, setPanelAncho] = useState(320);
  const arrastre = useRef<{ x: number; ancho: number } | null>(null);
  /** Left column width (#406): the palette in Model. */
  const [paletaAncho, setPaletaAncho] = useState(236);
  const arrastreIzquierda = useRef<{ x: number; ancho: number } | null>(null);
  /** Height of the results table under the Results map (the dock of #394) and its tab. */
  const [dockAlto, setDockAlto] = useState(DOCK_ALTO);
  const arrastreDock = useRef<{ x: number; ancho: number } | null>(null);
  const [pestanaDock, setPestanaDock] = useState<PestanaDock>('tareas');
  /** The window height bounds the dock (QA of #394): a saved 640 px must not swallow a small window. */
  const [altoVentana, setAltoVentana] = useState(() => window.innerHeight);
  useEffect(() => {
    const medir = (): void => setAltoVentana(window.innerHeight);
    window.addEventListener('resize', medir);
    return () => window.removeEventListener('resize', medir);
  }, []);
  /** The height drawn: the saved one, or less while the window cannot fit it. */
  const altoDock = Math.min(dockAlto, dockMax(altoVentana));
  /** Compact (icons only) palette; lifted from `Paleta` so the divider can snap to it (#406). */
  const [compacta, setCompacta] = useState(() => {
    try { return localStorage.getItem(storageKey('paleta')) === 'compacta'; } catch { return false; }
  });
  /**
   * Which regions each mode shows (#412). Written by the toggles only, through the ref, and
   * always whole — the desktop bridge merges shallowly, so a partial map would forget modes.
   */
  const [paneles, setPaneles] = useState<Paneles>(() => sanearPaneles(null));
  const panelesRef = useRef(paneles);
  /**
   * The right panel shown anyway while the scenario window is detached (#412). Not persisted:
   * the detached window hides the panel it came from, and each detach starts hidden again.
   */
  const [verConVentana, setVerConVentana] = useState(false);
  /**
   * Preferencia de idioma (LILA-210): `auto` sigue al sistema. Se guarda la preferencia y no el
   * idioma resuelto, y el idioma vivo lo lleva `i18n.ts` —de ahí `useLocale()`, que es lo que
   * pone al día lo que se pinta fuera de React y lo que va en la `key` de `TokenSim`—.
   */
  const [idioma, setIdioma] = useState<Preferencia>('auto');
  const locale = useLocale();
  const ajustesDialog = useRef<HTMLDialogElement>(null);
  /** The About window (#408, LILA-381), or `null` while closed. Same model as the scenario window. */
  const [ventanaAcerca, setVentanaAcerca] = useState<Window | null>(null);
  /** The Easter-egg karaoke overlay (QA of #387, Low): while it plays neither ⌘, nor the native
   * menu may open Settings or About on top of it. `Karaoke` keeps its timer in a `ref`, so the
   * re-render this state causes does not restart it. */
  const [karaoke, setKaraoke] = useState(false);
  const [escenarioId, setEscenarioId] = useState('as-is.scenario.json');
  /**
   * The scenario panel detached to its own window (design 2c), or `null` while docked. It is the
   * `Window` itself: `VentanaFlotante` portals into it from this same tree, so there is no state
   * to sync between the two.
   */
  const [ventanaEscenario, setVentanaEscenario] = useState<Window | null>(null);
  /** #396: the step the quick view's «Edit in …» asked the scenario panel to open, until it does. */
  const [pasoPedido, setPasoPedido] = useState<PasoId | null>(null);
  /**
   * Lote M, C1: the problems that hold a run back as the panel counts them (E-* only: warnings
   * run), for the badge of «▶ Simulate»; and a request to the panel to take the person to the first
   * one (a new number is a new request, `null` none; the panel acknowledges it).
   */
  const [conteoPanel, setConteoPanel] = useState(0);
  const [irAlProblema, setIrAlProblema] = useState<number | null>(null);
  /** Lote M, C4: the Simulate panel's step on screen (`ScenarioPanel.onPasoVisible`). */
  const [pasoVisible, setPasoVisible] = useState<PasoId | null>(null);
  /**
   * Lote M, C6: the slot of the Simulate sub-bar where the panel draws its six named steps (a DOM
   * node, not a copy of the step: the step stays the panel's own state, see `barraPasos`).
   */
  const [ranuraPasos, setRanuraPasos] = useState<HTMLDivElement | null>(null);
  /** Last known geometry of that window; read with the preferences, written when it moves away. */
  const geomEscenario = useRef<Geometria | undefined>(undefined);
  const toggleEscenario = useRef<HTMLButtonElement>(null);
  /** The Results view detached to its own window (#395), same pattern as the scenario's. */
  const [ventanaResultados, setVentanaResultados] = useState<Window | null>(null);
  const geomResultados = useRef<Geometria | undefined>(undefined);
  const toggleResultados = useRef<HTMLButtonElement>(null);
  // Los escenarios se editan en el panel (LILA-061), así que dejan de ser una constante de
  // módulo: el mapa entero es estado, y `simular()` corre siempre lo que el panel tiene ahora.
  const [escenarios, setEscenarios] = useState<Escenarios>(ESCENARIOS_INICIALES);
  /** `elsewhere` of the live reparse: the ids of the file's other processes (#546). */
  const [otrosProcesos, setOtrosProcesos] = useState<ValidatedBpmnModel['elsewhere']>({});
  /** The scenarios as they are now, for the reparse that does not rerun when they change (#546). */
  const escenariosVivos = useRef(escenarios);
  escenariosVivos.current = escenarios;
  // IR del diagrama del lienzo, para que el panel valide con `validateScenario` (reglas R3…R14)
  // y no solo con el esquema. `null` mientras no se haya podido parsear.
  const [ir, setIr] = useState<ProcessIR | null>(null);
  /**
   * The errors of the canvas model, from the same deferred reparse that sets `ir`: the constructs
   * the simulator does not run (`E-NOSOP`, #455) and, since #722, the structural ones Run raises
   * (`E-INALCANZABLE`, `E-GATEWAY-SIN-ARISTAS`, `E-SIN-START`…). An empty «New» has none (#409):
   * see `erroresDeModeloEnVivo`. `name` is read from the canvas for what the IR does not hold.
   */
  const [erroresModelo, setErroresModelo] = useState<readonly (ErrorDeModelo & { name?: string })[]>([]);
  const [seleccion, setSeleccion] = useState<string | null>(null);
  // La última corrida y el interruptor son todo el estado del overlay (LILA-064). Poner
  // `corrida` a `null` es lo que "apaga" el overlay al cambiar de escenario o de modelo: no hay
  // una segunda ruta de limpieza que se pueda olvidar de correr.
  const [corrida, setCorrida] = useState<Corrida | null>(null);
  /** Results' «Heat map» layer (it took the place of the Simulate panel's «Bottlenecks» switch). */
  const [verCuellos, setVerCuellos] = useState(true);
  /** Results' «Tokens» layer: the time bar and the replay on the same map (it replaced Animate). */
  const [verTokens, setVerTokens] = useState(true);
  /** The tokens playing; Space and the bar's button flip it. */
  const [reproduciendo, setReproduciendo] = useState(false);
  /**
   * Compare inside Results (Lote M): `ref` is the reference (left map, the base of every delta),
   * `otro` the scenario compared with it. A side without a current run is simulated by the effect
   * below («simulated when picked»); `fallaComparar` holds the side that failed, for its card.
   */
  const [comparacion, setComparacion] = useState<{ ref: string; otro: string } | null>(null);
  const [fallaComparar, setFallaComparar] = useState<{ id: string; mensaje: string } | null>(null);
  /** The comparison side being simulated right now, if the run in flight is one. */
  const ladoEnVuelo = useRef<string | null>(null);
  /** A comparison side whose run was cancelled: it waits on its card for Retry (QA of #603). */
  const [pausaComparar, setPausaComparar] = useState<string | null>(null);
  /** Sides already simulated for the comparison at a revision, so a run that fails is not retried in a loop. */
  const intentosComparar = useRef(new Set<string>());
  /** The scenario each duplicate came from (this session): its first run opens compared with it. */
  const origenDuplicado = useRef(new Map<string, string>());
  /** Model's «Validate paths» (the token walk of bpmn-js-token-simulation, LILA-065), on or off. */
  const [rutasActivas, setRutasActivas] = useState(false);
  const [sim, setSim] = useState<EstadoSim>({ tipo: 'inactivo' });
  // Corrida en vuelo. `runInWorker` traduce `abort()` a `worker.terminate()` (LILA-059), que es
  // la única forma real de pararla: `simulate` es síncrono y el worker no lee su cola mientras
  // corre. Sin esto, cambiar de escenario a mitad de una corrida deja el worker vivo y su
  // resultado llega tarde y pinta el overlay del escenario **anterior** sobre el selector nuevo
  // — justo lo contrario de la aceptación de LILA-064, y verificado en navegador.
  const enVuelo = useRef<AbortController | null>(null);
  /**
   * Event log of each run, by run id (#331). It is memory only, on purpose: `StoredRun` and the
   * `.lila` container carry the `RunResult`, not the log — up to ten thousand rows per run would
   * multiply the size of a saved project for something only the replay reads.
   *
   * // ponytail: reopening a `.lila` therefore animates nothing until the scenario is run again,
   * // which is what `S.animacion.sinLog` says. Upgrade path: an optional `log.jsonl` entry in
   * // the container, gated by a setting.
   */
  const logs = useRef(new Map<string, LogDeCorrida>());

  const currentToken = procesos.length > 1
    ? repositoryToken(projectId, procesos.map((p, i) => (i === activo
      ? { slug: p.slug, name: p.name, revision, scenarioRevisions, runIds: runs.map((r) => r.id) }
      : tokenPart(p))))
    : changeToken(projectId, revision, scenarioRevisions, runs.map((r) => r.id));
  // A value still being typed in an extended attribute also counts as unsaved (#509).
  const borradorPendiente = useBorradorPendiente();
  const dirty = currentToken !== savedToken || borradorPendiente;
  const tokenRef = useRef(currentToken);
  tokenRef.current = currentToken;
  const latest = Object.keys(escenarios).flatMap((name) => {
    const run = [...runs].reverse().find((r) => r.scenarioName === name && isCurrentRun(r, revision, scenarioRevisions));
    return run ? [run] : [];
  });
  const ordered = [...latest].sort((a, b) => Number(b.scenarioName === baseId) - Number(a.scenarioName === baseId));
  const comparable = ordered.length >= 2 && ordered.some((r) => r.scenarioName === baseId);

  /** Última corrida válida del escenario elegido: la que pintan el overlay y la animación (#331). */
  const corridaActual = useMemo(
    () => [...runs].reverse().find((r) => r.scenarioName === escenarioId && isCurrentRun(r, revision, scenarioRevisions)),
    [runs, escenarioId, revision, scenarioRevisions],
  );

  useEffect(() => {
    const run = corridaActual;
    setCorrida(run && ir ? { result: run.result, scenario: run.inputs.scenario as unknown as ResolvedScenario, originalIds: ir.source.originalIds } : null);
  }, [corridaActual, ir]);

  /**
   * Replay of that run's event log, or `null` when there is no run for the scenario or the log is
   * no longer in memory (a project reopened from a file). Rebuilt only when the run changes: it
   * walks the log once, and the clock of `Replay.tsx` reads it without touching the engine.
   */
  const replay = useMemo(() => {
    const log = corridaActual === undefined ? undefined : logs.current.get(corridaActual.id);
    if (log === undefined || ir === null || corridaActual === undefined) return null;
    return buildReplay(log.rows, ir, corridaActual.inputs.scenario as unknown as ResolvedScenario,
      { truncated: log.truncated });
  }, [corridaActual, ir]);

  useEffect(() => { adapter?.setDirty?.(dirty); }, [adapter, dirty]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    // Electron main coordina la confirmación nativa por el adaptador.
    if (!adapter?.onSaveRequested) window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [adapter, dirty]);
  const saveRef = useRef<() => Promise<SaveOutcome>>(async () => 'cancelled');
  saveRef.current = () => saveWithOutcome();
  useEffect(() => adapter?.onSaveRequested?.(() => saveRef.current()), [adapter]);

  /**
   * Todo lo que el archivo original tiene y el XML exportado no tendrá: los avisos del import
   * que implican pérdida (LILA-193) y las referencias que ya venían rotas (LILA-192). Es la
   * misma lista que se pinta en el pie y que enumera el diálogo de confirmación.
   */
  const perdidasAlExportar = [...estado.perdidas, ...estado.refsRotas];

  /**
   * `true` si se puede escribir: no hay pérdida, o el usuario la aceptó en el diálogo. Exportar y
   * guardar comparten esta puerta porque los dos escriben un .bpmn mutilado (LILA-192).
   */
  async function aceptaPerdida(verbo: VerboPerdida): Promise<boolean> {
    if (perdidasAlExportar.length === 0) return true;
    respuestaPerdida.current?.(false);
    return new Promise<boolean>((resolve) => { respuestaPerdida.current = resolve; setConfirmarPerdida(verbo); });
  }
  function responderPerdida(acepta: boolean): void {
    const resolver = respuestaPerdida.current;
    respuestaPerdida.current = null;
    setConfirmarPerdida(null);
    resolver?.(acepta);
  }

  /**
   * R-PLAN-6: the other processes of the project, by BPMN process id, for the call activities of
   * the process on the canvas that run the process they call.
   */
  /**
   * R-PLAN-6: the process on the canvas was stored without scenarios (one another process runs in
   * place takes its parameters from the caller). The default AS-IS the panel shows for it is written
   * back only once it is edited.
   */
  const sinEscenariosGuardados = useRef(false);
  const llamados = useMemo(() => calledModels(procesos.filter((_, i) => i !== activo).map((p) => p.model.xml), processIds), [procesos, activo]);
  const llamadosRef = useRef(llamados);
  llamadosRef.current = llamados;

  /** The process on the canvas as it is now: the exported XML plus its scenarios and runs. */
  async function procesoActual(): Promise<ProcessDocument> {
    if (modelador === null) throw new Error(S.app.errorModeladorNoListo);
    const atRevision = revisionRef.current;
    // `guardar()` ya obtuvo el sí del usuario si había pérdida; aquí no se decide nada.
    const xml = await modelador.exportar({ aceptarPerdida: true });
    if (atRevision !== revisionRef.current) throw new Error(S.app.errorModeloCambio);
    // #546: every reader of a process picks it by its scenarios (`ParseBpmnOptions.scenarios`).
    const parsed = await parseBpmn(xml, { scenarios: Object.values(escenarios) });
    const yo = procesos[activo];
    // A one-process project keeps the slug it already has (#517, item 4: deleting down to one and
    // adding another must not move it to a new folder) while that slug is still its own on disk —
    // listed by the repository it was read from or last saved as — or no folder holds it yet.
    // Otherwise (a version 1 project, or one saved back to version 1 over its old `processes/`
    // folder) the day it grows it takes a free one, never the folder of a process deleted before
    // (QA of #511).
    const propio = yo !== undefined && (procesos.length > 1 || slugsEnDisco.current.has(yo.slug) || !slugsOcupados().includes(yo.slug));
    // R-PLAN-6: a process stored without scenarios stays so while the default shown for it is untouched.
    const propios = processIds(xml);
    const sinTocar = sinEscenariosGuardados.current && runs.length === 0
      && procesos.some((p, i) => i !== activo && inPlaceCallers(p.model.xml, propios).length > 0)
      && JSON.stringify(escenarios) === JSON.stringify(defaultScenarios(parsed.ir));
    return { slug: propio ? yo.slug : processSlug(yo?.name ?? projectName, slugsOcupados()), name: yo?.name ?? projectName,
      model: { id: parsed.ir.id, name: archivo, xml, revision: atRevision },
      scenarios: sinTocar ? {} : escenarios, scenarioRevisions: sinTocar ? {} : scenarioRevisions, runs };
  }
  async function snapshot(): Promise<ProjectDocument> {
    return (await snapshotConRevision()).doc;
  }
  /**
   * The document plus the revision of the CANVAS process it read (QA of #511, must-fix 1): the save
   * compares that one with `revisionRef`, not `doc.model.revision`, which is the first process's.
   */
  async function snapshotConRevision(): Promise<{ doc: ProjectDocument; revision: number }> {
    const actual = await procesoActual();
    const doc: ProjectDocument = { version: 1, id: projectId, name: projectName,
      model: actual.model, scenarios: actual.scenarios, scenarioRevisions: actual.scenarioRevisions, runs: actual.runs,
      ...(projectProblems.length ? { problems: projectProblems } : {}) };
    // #498: every process of the repository, the canvas one read back live.
    return {
      doc: procesos.length > 1 ? withProcesses(doc, procesos.map((p, i) => (i === activo ? actual : p))) : doc,
      revision: actual.model.revision,
    };
  }
  async function guardar(saveAs = false, asFolder = false): Promise<boolean> {
    return await saveWithOutcome(saveAs, asFolder) === 'saved';
  }

  /** `asFolder` solo cuenta con `saveAs`: elige carpeta de proyecto en vez de `.lila` (ADR-027). */
  async function saveWithOutcome(saveAs = false, asFolder = false): Promise<SaveOutcome> {
    if (adapter === null) return 'cancelled';
    // #522: an export (or another save, open or tab switch) holds the file lock; say so.
    if (ioLock.current) { setIoError(S.app.guardadoOcupado); return 'cancelled'; }
    // A value still being typed goes into the file too, on ⌘S and on the close guard (#509).
    confirmarEdicionEnCurso(serviciosDe(modelador)?.directEditing);
    // Guardar reescribe `model.bpmn` en disco: con pérdida pasa por el mismo diálogo que
    // exportar y no toca el archivo hasta que el usuario lo acepta (LILA-192). Cancelar
    // devuelve `false`, que es lo que el cierre de Electron lee como «no se guardó» y le hace
    // cancelar el cierre: la ventana sigue abierta con el diálogo delante, sin nada perdido.
    if (!await aceptaPerdida('guardar')) return 'cancelled';
    // #535: something started in the same task may have taken the lock during that await.
    const soltar = tomarIoLock();
    if (soltar === null) { setIoError(S.app.guardadoOcupado); return 'cancelled'; }
    setIoError(null);
    try {
      const { doc: leido, revision: revisionGuardada } = await snapshotConRevision();
      // Un guardado normal en modo suelto escribe SOLO el `.bpmn` (`diagramOnly`, LILA-206): los
      // escenarios y las corridas siguen sin estar en disco. El token guardado avanza entonces
      // únicamente en la revisión del modelo y conserva los escenarios/corridas que SÍ estaban
      // guardados; con el token completo, editar un escenario y pulsar ⌘S dejaba el pie en
      // «Guardado» y la guardia de cierre dejaba salir sin escribirlo (LILA-208, hallazgo 2 del QA).
      // A loose diagram that grew a second process (#498) is saved whole, as a new destination
      // (`DesktopStore`): it is no longer a diagram-only save.
      const repositorio = (leido.processes?.length ?? 0) > 0;
      // #613: saved as a project, a loose diagram becomes its `model.bpmn` (`proyectoDeSuelto`).
      const deSuelto = suelto && (saveAs || repositorio);
      const doc = deSuelto ? proyectoDeSuelto(leido) : leido;
      const previo: readonly [string, number, Record<string, number>, string[]] | null =
        suelto && !saveAs && !repositorio && savedToken !== '' ? JSON.parse(savedToken) : null;
      const token = previo === null
        ? documentToken(doc)
        : changeToken(doc.id, doc.model.revision, previo[2], previo[3]);
      const saved = await adapter.saveProject(doc, { saveAs, ...(asFolder ? { asFolder: true } : {}) });
      if (saved === null) return 'cancelled';
      // A one-process save writes version 1: its old `processes/<slug>/` is no longer its own (#517).
      slugsEnDisco.current = new Set(repositorio ? processesOf(doc).map((p) => p.slug) : []);
      // «Guardar como» crea el proyecto completo en la carpeta elegida: deja de ser suelto.
      if (saveAs || repositorio) setSuelto(false);
      if (deSuelto) {
        // What was written, from now on: the canvas file and every process are the project's model.bpmn.
        const viejo = archivo;
        if (viejo !== MODELO_PROYECTO) { setArchivo(MODELO_PROYECTO); setEscenarios((actuales) => escenariosDelProyecto(actuales, viejo)); }
        setProcesos((lista) => lista.map(procesoDelProyecto));
      }
      setSavedToken(token);
      // B puede cerrar antes del siguiente efecto de React; publicar el dirty confirmado.
      const unchanged = token === tokenRef.current && revisionGuardada === revisionRef.current;
      adapter.setDirty?.(!unchanged);
      return unchanged ? 'saved' : previo !== null ? 'diagram-only' : 'cancelled';
    } catch (e) { setIoError(e instanceof Error ? e.message : String(e)); return 'failed'; }
    finally { soltar(); }
  }
  async function activate(raw: ProjectDocument, saved: boolean, expectedToken: string): Promise<boolean> {
    if (modelador === null) return false;
    const doc = readProject(raw);
    const parsed = await parseBpmn(doc.model.xml, { scenarios: Object.values(doc.scenarios) });
    if (expectedToken !== tokenRef.current) throw new Error(S.app.errorProyectoCambio);
    cancelarCorrida();
    if (!await modelador.abrir(doc.model.xml)) return false;
    revisionRef.current = doc.model.revision; setRevision(doc.model.revision);
    // #498: a repository opens on its first process; a version 1 project has no list at all. A
    // repository that lists a single process is still one (#517, item 5): it keeps its name and slug.
    const lista = doc.process !== undefined || (doc.processes?.length ?? 0) > 0 ? processesOf(doc) : [];
    slugsEnDisco.current = new Set(lista.map((p) => p.slug));
    procesoEnLienzo.current = lista[0]?.slug;
    setProcesos(lista); setActivo(0); setOrigen(null); setAvisoLlamada(null);
    slugsBorrados.current.clear();
    setProjectProblems(doc.problems ?? []);
    setSuelto(doc.loose === true);
    setCambioExterno(false); // A notice about the project being left, or the one just reloaded.
    if (doc.problems?.length) setIoError(doc.problems.map((p) => S.app.problemaDeArchivo(p.file, p.message)).join(' · '));
    setProjectId(doc.id); setProjectName(doc.name); setProcesoId(doc.model.id); setArchivo(doc.model.name);
    // Una carpeta sin `*.scenario.json` —un `.bpmn` suelto abierto por doble clic (LILA-072), o
    // una carpeta con el modelo puesto a mano— arranca con el AS-IS por defecto, el mismo de
    // «Nuevo», en vez de dejar el pie con un «escenario desconocido» que el usuario no provocó.
    // #581: bases first, each followed by what extends it — the engine stores them by file name.
    const scenarios = Object.keys(doc.scenarios).length === 0 ? defaultScenarios(parsed.ir) : ordenarEscenarios(doc.scenarios);
    sinEscenariosGuardados.current = Object.keys(doc.scenarios).length === 0;
    setComparacion(null); setFallaComparar(null); origenDuplicado.current.clear();
    setEscenarios(scenarios); setScenarioRevisions({ ...doc.scenarioRevisions }); setRuns([...doc.runs]);
    const first = Object.keys(scenarios)[0] ?? 'as-is.scenario.json';
    // #420: the first IR of an opened project is a baseline, not a list of new nodes to seed.
    nodosVistos.current = null; conocidos.current.clear(); sembrados.current.clear();
    setEscenarioId(first); setBaseId(first); setSeleccion(null); setCorrida(null); setIr(parsed.ir); setModo('modelar'); setBienvenida(false);
    setSavedToken(saved ? documentToken(doc) : '');
    return true;
  }

  /**
   * Puts process `indice` of `lista` on the canvas with its scenarios and runs (#498) — the part
   * of `activate` that is per process. The mode stays; the scenario goes back to the process's
   * first one, and the overlay and the run in flight belong to the process being left.
   */
  async function cargarProceso(lista: readonly ProcessDocument[], indice: number): Promise<boolean> {
    const destino = lista[indice];
    if (modelador === null || destino === undefined) return false;
    const parsed = await parseBpmn(destino.model.xml, { scenarios: Object.values(destino.scenarios) });
    cancelarCorrida();
    if (!await modelador.abrir(destino.model.xml)) return false;
    procesoEnLienzo.current = destino.slug;
    revisionRef.current = destino.model.revision; setRevision(destino.model.revision);
    setProcesoId(destino.model.id); setArchivo(destino.model.name);
    const scenarios = Object.keys(destino.scenarios).length === 0 ? defaultScenarios(parsed.ir) : ordenarEscenarios(destino.scenarios);
    sinEscenariosGuardados.current = Object.keys(destino.scenarios).length === 0;
    setComparacion(null); setFallaComparar(null);
    setEscenarios(scenarios); setScenarioRevisions({ ...destino.scenarioRevisions }); setRuns([...destino.runs]);
    const first = Object.keys(scenarios)[0] ?? 'as-is.scenario.json';
    nodosVistos.current = null; conocidos.current.clear(); sembrados.current.clear();
    setEscenarioId(first); setBaseId(first); setSeleccion(null); setCorrida(null); setIr(parsed.ir);
    // Back to one process the project is version 1 again (`snapshot` writes no list), but the
    // entry is kept so the process keeps its name if a second one comes back (QA of #511, nit 9).
    setProcesos([...lista]); setActivo(indice);
    setAvisoLlamada(null);
    return true;
  }

  /**
   * Runs `accion` with the canvas process read back (`procesoActual`) and the whole list, under the
   * same lock and loss dialog as a save: leaving a process serializes it, so a diagram that would
   * lose something on export asks first (LILA-192).
   */
  async function conProcesos(accion: (lista: ProcessDocument[]) => Promise<void>): Promise<void> {
    if (modelador === null || ioLock.current || respuestaPerdida.current !== null) return;
    if (!await aceptaPerdida('guardar')) return;
    // #535: an export clicked in the same task took the lock during that await; it stays the export's.
    const soltar = tomarIoLock();
    if (soltar === null) return;
    setIoError(null);
    try {
      const actual = await procesoActual();
      await accion(procesos.length > 1 ? procesos.map((p, i) => (i === activo ? actual : p)) : [actual]);
    } catch (e) { setIoError(e instanceof Error ? e.message : String(e)); }
    finally { soltar(); }
  }

  /** Another tab (#498), or the process a call activity calls (#461, `desdeLlamada`). */
  function cambiarProceso(indice: number, desdeLlamada = false): Promise<void> {
    return conProcesos(async (lista) => {
      if (indice === activo || lista[indice] === undefined) return;
      const desde = lista[activo]!.slug;
      if (await cargarProceso(lista, indice)) setOrigen(desdeLlamada ? desde : null);
    });
  }

  /** The canvas «+» (#498): a new empty process in this project, named by the user. */
  function nuevoProceso(nombre: string): Promise<void> {
    return conProcesos(async (lista) => {
      const xml = newModelXml(nombre);
      await modelador?.comprobar?.(xml);
      const parsed = await parseBpmn(xml);
      const nuevo: ProcessDocument = {
        slug: processSlug(nombre, [...lista.map((p) => p.slug), ...slugsOcupados()]), name: nombre,
        model: { id: parsed.ir.id, name: 'model.bpmn', xml, revision: 0 },
        scenarios: defaultScenarios(parsed.ir), scenarioRevisions: {}, runs: [],
      };
      if (await cargarProceso([...lista, nuevo], lista.length)) setOrigen(null);
    });
  }

  function renombrarProceso(indice: number, nombre: string): void {
    if (procesos.length < 2 || ioLock.current) return;
    setProcesos(procesos.map((p, i) => (i === indice ? { ...p, name: nombre } : p)));
  }

  /** Deletes a process (#498) after the tab's confirmation; the last one cannot go. */
  async function borrarProceso(indice: number): Promise<void> {
    if (procesos.length < 2 || ioLock.current || procesos[indice] === undefined) return;
    const borrado = procesos[indice]!.slug;
    slugsBorrados.current.add(borrado);
    if (origen === borrado) setOrigen(null);
    if (indice !== activo) {
      const lista = procesos.filter((_, i) => i !== indice);
      setProcesos(lista);
      setActivo(activo > indice ? activo - 1 : activo);
      return;
    }
    // The canvas process goes: nothing of it has to be read back, so no loss dialog either.
    const soltar = tomarIoLock();
    if (soltar === null) return;
    setIoError(null);
    try {
      const lista = procesos.filter((_, i) => i !== indice);
      await cargarProceso(lista, Math.max(0, indice - 1));
    } catch (e) { setIoError(e instanceof Error ? e.message : String(e)); }
    finally { soltar(); }
  }

  /**
   * #461: a double-click on a call activity opens the process of this project whose BPMN process
   * id is its `calledElement`. Read through a ref so the canvas subscription, made once per canvas,
   * always sees the current list.
   */
  const dobleClicRef = useRef<(evento: EventoLienzo) => unknown>(() => undefined);
  dobleClicRef.current = (evento) => {
    const el = evento.element;
    if (el?.type !== 'bpmn:CallActivity') return undefined;
    const destino = el.businessObject?.calledElement?.trim() ?? '';
    if (destino === '') { setAvisoLlamada(S.procesos.llamadaSinDestino); return undefined; }
    // `tns:Process_B` names the same process as `Process_B` (a QName with its prefix).
    const local = destino.slice(destino.lastIndexOf(':') + 1);
    const nombra = (ids: readonly string[]): boolean => ids.includes(destino) || ids.includes(local);
    if (nombra([procesoId, ...(ir === null ? [] : [ir.id])])) { setAvisoLlamada(S.procesos.llamadaMismoProceso); return undefined; }
    const indice = procesos.findIndex((p, i) => i !== activo && nombra(processIds(p.model.xml)));
    // Unresolved: say so and let bpmn-js carry on with the name editing it does on a double-click.
    if (indice < 0) { setAvisoLlamada(S.procesos.llamadaSinResolver(destino)); return undefined; }
    void cambiarProceso(indice, true);
    return false;
  };
  useEffect(() => modelador?.suscribir(['element.dblclick'], (evento) => dobleClicRef.current(evento), 1500), [modelador]);
  // Autosave (#459): a dirty document goes to main as a `.lila` 5 s after its first unsaved
  // change, then at most every 5 s while it stays dirty — a throttle, not a debounce, so steady
  // editing still gets copied. Main deletes the copy by itself when the document is clean again.
  // Only the desktop bridge has it.
  const autoguardado = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  useEffect(() => {
    if (!dirty || modelador === null || window.lila?.writeRecovery === undefined) {
      if (autoguardado.current !== null) clearTimeout(autoguardado.current);
      autoguardado.current = null;
      return;
    }
    if (autoguardado.current !== null) return; // The pending write will carry this change too.
    const copiar = (): void => {
      // A tab switch, save or open in progress has the canvas and `procesos` out of step (QA of
      // #511, nit 8): wait for it instead of copying process B's diagram into process A's slot.
      if (ioLock.current) { autoguardado.current = setTimeout(copiar, 500); return; }
      autoguardado.current = null;
      void snapshotRef.current().then((doc) => window.lila?.writeRecovery?.(encodeLila(doc))).catch(() => {});
    };
    autoguardado.current = setTimeout(copiar, AUTOGUARDADO_MS);
  }, [currentToken, dirty, modelador]);
  useEffect(() => () => { if (autoguardado.current !== null) clearTimeout(autoguardado.current); }, []);
  const sessionRestored = useRef(false);
  useEffect(() => {
    if (modelador === null || sessionRestored.current) return;
    sessionRestored.current = true;
    const doc = adapter?.restoreSession?.();
    if (!doc) return;
    // Nothing else runs before the first canvas, so the lock is free here.
    const soltar = tomarIoLock();
    if (soltar === null) return;
    void activate(doc, true, tokenRef.current)
      .catch((error: unknown) => setIoError(error instanceof Error ? error.message : String(error)))
      .finally(soltar);
  }, [modelador, adapter]);

  /**
   * Activates what Open, Open recent, a double-click or Import BPMN… just read. The adapter took it
   * as the active project when it read it; if it does not open (it does not parse), the adapter goes
   * back to the project still on the canvas, or its Save would fail with E-PROYECTO-DISTINTO
   * (QA of #593).
   */
  async function activarLeido(doc: ProjectDocument, beforeToken: string): Promise<void> {
    let abierto = false;
    try { abierto = await activate(doc, true, beforeToken); } finally { if (!abierto) adapter?.undoOpen?.(); }
  }

  async function projectAction(kind: ProjectAction, confirmed = false): Promise<void> {
    // QA de #258: el diálogo de pérdida es modal para el ratón, pero Cmd+O/Cmd+N —y en Electron
    // los aceleradores del menú nativo— llegan igual por `window`. Sin esta puerta, abrir otro
    // proyecto mientras el diálogo espera cambiaba el documento por debajo y lo dejaba pidiendo
    // permiso para perder referencias que ya no son de este archivo. Es la ref y no el estado:
    // el `onClick` de «Guardar y continuar» quedó cerrado sobre el render en el que el diálogo
    // aún estaba abierto, y con el estado se bloquearía a sí mismo.
    if (adapter === null || modelador === null || ioLock.current || respuestaPerdida.current !== null) return;
    if (dirty && !confirmed) { setPendingAction(kind); return; }
    const beforeToken = tokenRef.current;
    recordarFocoLienzo();
    const soltar = tomarIoLock();
    if (soltar === null) return;
    setIoError(null); cancelarCorrida();
    try {
      if (kind === 'open' || kind === 'openFile') {
        const doc = await adapter.openProject(kind === 'openFile' ? { fileOnly: true } : undefined);
        if (doc) await activarLeido(doc, beforeToken); return;
      }
      if (typeof kind === 'object' && 'lanzado' in kind) {
        const doc = await adapter.openHandle?.(kind.lanzado) ?? null;
        if (doc) await activarLeido(doc, beforeToken);
        return;
      }
      if (typeof kind === 'object' && 'ejemplo' in kind) {
        // #458, QA of #505 (S2c, N3): forget the adapter's previously active folder/document so
        // the next «Save» treats this pathless project as a first save instead of comparing its
        // id against whatever was active before (E-PROYECTO-DISTINTO) — but only AFTER `activate`
        // succeeds. Forgetting first and then failing (`modelador.abrir` returning false) left the
        // old project on screen with the adapter's folder already gone, so the next ⌘S would have
        // asked «Save as» instead of saving it in place.
        const activado = await activate(proyectoDeEjemplo(kind.ejemplo), true, beforeToken);
        if (activado) adapter.forget?.();
        return;
      }
      if (typeof kind === 'object') {
        const doc = await adapter.openRecent?.(kind.recent, kind.file);
        if (doc) await activarLeido(doc, beforeToken);
        else if (doc === null) setIoError(S.app.errorRecienteAusente);
        return;
      }
      let data = { xml: newModelXml(), name: 'model.bpmn' };
      if (kind === 'bpmn') {
        // File → Import BPMN… (#591). A `.bpmn` the desktop dialog authorized opens where it is,
        // through the same door as a double-click (`openRecent` with its `file`, a loose diagram);
        // anything else comes back as its text.
        const elegido = await adapter.importBpmn?.() ?? null;
        if (elegido === null) return;
        if ('dir' in elegido) {
          const doc = await adapter.openRecent?.(elegido.dir, elegido.file);
          if (doc) await activarLeido(doc, beforeToken);
          return;
        }
        data = elegido;
      }
      const parsed = await parseBpmn(data.xml);
      await modelador.comprobar?.(data.xml);
      const doc: ProjectDocument = { version: 1, id: crypto.randomUUID(), name: kind === 'new' ? S.app.proyectoNuevo : data.name.replace(/\.(bpmn|xml)$/i, ''),
        model: { id: parsed.ir.id, name: 'model.bpmn', xml: data.xml, revision: 0 },
        scenarios: defaultScenarios(parsed.ir), scenarioRevisions: {}, runs: [] };
      // An imported file is not a project yet: like a gallery example it opens with no file
      // behind it, and the first Save asks where (no folder dialog, no download up front).
      if (kind === 'bpmn') { if (await activate(doc, true, beforeToken)) adapter.forget?.(); return; }
      const created = await adapter.createProject(doc);
      if (created) await activate(created, true, beforeToken);
    } catch (e) {
      const mensaje = e instanceof Error ? e.message : String(e);
      // An unreadable or non-BPMN import says so like any diagram that does not open (#591).
      setIoError(kind === 'bpmn' ? S.app.errorAbrirDiagrama(mensaje) : mensaje);
    }
    finally {
      soltar();
      if (enfocarTrasRecarga.current) setFocoPendiente((n) => n + 1);
    }
  }

  /**
   * #539: an agent rewrote the open project on disk (main's watcher, `projectWatcher.ts`). Clean,
   * it reloads at once; with unsaved changes it asks first (`cambioExterno`). «Keep mine» only
   * dismisses: the next save still meets `E-CAMBIO-EXTERNO`, as it did before there was a watcher.
   */
  const alCambiarFueraRef = useRef<() => void>(() => undefined);
  alCambiarFueraRef.current = () => {
    if (dirty) { setCambioExterno(true); return; }
    void recargar();
  };
  useEffect(() => adapter?.onExternalChange?.(() => alCambiarFueraRef.current()), [adapter]);

  /**
   * Reads the open project again through the same door as Open, keeping the mode, the process on
   * the canvas and the scenario in use when they are still there. A save, open or dialog in progress
   * goes first; the change is looked at again when it is over. `enfocar`: it came from the notice's
   * button, which goes away with it, so the focus goes to the canvas instead of falling to `body`.
   */
  async function recargar(enfocar = false): Promise<void> {
    setCambioExterno(false);
    if (adapter?.reload === undefined || modelador === null) return;
    if (ioLock.current || respuestaPerdida.current !== null || pendingAction !== null) {
      setTimeout(() => alCambiarFueraRef.current(), 500);
      return;
    }
    const slug = procesos[activo]?.slug;
    const escenario = escenarioId;
    const base = baseId;
    const modoPrevio = modo;
    // Every selected element by id, one or several (#568).
    const elegidos = (serviciosDe(modelador)?.selection.get() ?? []).map((el) => el.id);
    const beforeToken = tokenRef.current;
    recordarFocoLienzo();
    const soltar = tomarIoLock();
    if (soltar === null) return;
    setIoError(null); cancelarCorrida();
    try {
      const raw = await adapter.reload();
      // Deleted on disk: `openRecent` already took it off the recents, and says so.
      if (raw === null) { setIoError(S.app.errorRecienteAusente); return; }
      if (!await activate(raw, true, beforeToken)) return;
      const doc = readProject(raw);
      const lista = (doc.processes?.length ?? 0) > 0 ? processesOf(doc) : [];
      const indice = slug === undefined ? -1 : lista.findIndex((p) => p.slug === slug);
      if (indice > 0 && !await cargarProceso(lista, indice)) return;
      const escenarios = indice > 0 ? lista[indice]!.scenarios : doc.scenarios;
      if (escenario in escenarios) setEscenarioId(escenario);
      if (base in escenarios) setBaseId(base);
      setModo(modoPrevio); // `activate` goes back to Model, as an Open does; a reload stays put.
      // The import made new elements: select the same ids in them, so the properties panel and the
      // quick view show (and edit) the reloaded elements, not the ones from before (QA of #539).
      // `seleccionar` leaves out an id that is gone or not on the plane on screen (#568).
      if (elegidos.length > 0) modelador.seleccionar?.(elegidos);
    } catch (e) { setIoError(e instanceof Error ? e.message : String(e)); }
    finally {
      soltar();
      if (enfocar) enfocarTrasRecarga.current = true;
      if (enfocarTrasRecarga.current) setFocoPendiente((n) => n + 1);
    }
  }
  /**
   * The canvas is `inert` while `ioBusy` (QA round 2 of #551): focusing it from `recargar` itself
   * fails silently, so it is focused once the render that lifts `inert` has been committed. Set by
   * the notice's «Reload», and by `recordarFocoLienzo` when an open or an automatic reload starts
   * with the focus on the canvas: the import replaces the canvas's `svg`, and the focus with it.
   */
  const enfocarTrasRecarga = useRef(false);
  // Bumped when the operation ends, so the effect runs even if React batched `ioBusy`'s true and
  // false into one render (then `ioBusy` alone would not change).
  const [focoPendiente, setFocoPendiente] = useState(0);
  function recordarFocoLienzo(): void {
    if (document.activeElement?.closest('.djs-container') != null) enfocarTrasRecarga.current = true;
  }
  useEffect(() => {
    if (ioBusy || !enfocarTrasRecarga.current) return;
    enfocarTrasRecarga.current = false;
    modelador?.enfocar?.();
  }, [ioBusy, focoPendiente, modelador]);

  /** Mata la corrida en vuelo, si la hay. Idempotente. */
  function cancelarCorrida(): void {
    // QA of #603: a comparison side cancelled here waits on its card for Retry.
    const lado = ladoEnVuelo.current;
    if (lado !== null && enVuelo.current !== null) {
      ladoEnVuelo.current = null;
      for (const k of [...intentosComparar.current]) if (k.startsWith(`${lado}@`)) intentosComparar.current.delete(k);
      setPausaComparar(lado);
    }
    enVuelo.current?.abort();
    enVuelo.current = null;
    setSim({ tipo: 'inactivo' });
  }

  /**
   * Cambiar de escenario invalida el resultado anterior: el overlay se limpia aquí y se vuelve a
   * pintar cuando termine la corrida nueva. La corrida en vuelo es del escenario viejo, así que se
   * mata: si no, terminaría después y pintaría sus cuellos de botella bajo el nombre del nuevo.
   */
  function elegirEscenario(id: string): void {
    setEscenarioId(id);
    soltarSeleccion();
    cancelarCorrida();
    const run = latest.find((r) => r.scenarioName === id);
    setCorrida(run && ir ? { result: run.result, scenario: run.inputs.scenario as unknown as ResolvedScenario, originalIds: ir.source.originalIds } : null);
  }

  /** Every write to an existing scenario: the panel (docked or detached) and the #420 seeding. */
  function cambiarEscenario(archivo: string, escenario: Record<string, unknown>): void {
    setEscenarios((previos) => ({ ...previos, [archivo]: escenario }));
    // Editing an `extends` parent also invalidates its descendants.
    setScenarioRevisions((previous) => nextScenarioRevisions(archivo, escenarios, previous));
    // The scenario changed, so the result on screen belongs to the previous one: same treatment
    // as picking another scenario in the selector (LILA-064).
    cancelarCorrida();
    setCorrida(null);
  }

  /**
   * «Duplicate» of «Scenario ▾» (#581): the copy extends the active scenario, becomes the active
   * one with its name ready to edit in the dropdown, and remembers where it came from so its first
   * run opens compared with it. A copy is made to be changed, so Results gives way to Simulate.
   */
  function duplicarActivo(): { archivo: string; nombre: string } {
    const copia = duplicarEscenario(escenarioId, escenarios[escenarioId] ?? {}, Object.keys(escenarios));
    anadirEscenario(copia.archivo, copia.escenario);
    origenDuplicado.current.set(copia.archivo, escenarioId);
    if (modo === 'resultados') elegirModo('simular');
    return { archivo: copia.archivo, nombre: String(copia.escenario['name'] ?? copia.archivo) };
  }

  /** A new scenario (a duplicate, from the dropdown or the panel) becomes the active one. */
  function anadirEscenario(archivo: string, escenario: Record<string, unknown>): void {
    setEscenarios((previos) => ({ ...previos, [archivo]: escenario }));
    // Cualquier padre extends editado invalida también sus descendientes.
    setScenarioRevisions((previous) => nextScenarioRevisions(archivo, escenarios, previous));
    setEscenarioId(archivo);
    soltarSeleccion();
    cancelarCorrida();
    setCorrida(null);
  }

  /**
   * Lote M: another scenario starts with nothing selected. A selection left from the previous one
   * (the «Approved» flow of Routes) would filter the next step to that element only, so the copy's
   * Resources would open on «selected element» instead of the resource list.
   */
  function soltarSeleccion(): void {
    setSeleccion(null);
    modelador?.servicios.selection.select([]);
  }

  /**
   * A column divider (design 2a, #406): primary-button drag and arrow keys, persisted when the
   * gesture ends and only if the width changed. Arrows follow the ARIA splitter convention: they
   * move the divider, so ArrowLeft widens the right panel and narrows the left column (`signo`).
   * Double-click and Enter hide or show that side (#412) instead; while it is hidden, dragging and
   * arrows do nothing. `resolver` turns a proposed width into the one to keep (clamped, or the
   * palette's compact snap). `eje: 'y'` (the Simulate dock, #394) reads the pointer's `clientY` and
   * the up and down arrows instead; `gesto.x` then holds that coordinate and `ancho` the height.
   */
  function divisor(o: {
    valor: number;
    signo: 1 | -1;
    eje?: 'x' | 'y';
    resolver: (px: number, teclado: boolean) => number;
    fijar: (px: number) => void;
    persistir: (px: number) => void;
    alternar: () => void;
    oculto: boolean;
    gesto: React.MutableRefObject<{ x: number; ancho: number } | null>;
  }): React.HTMLAttributes<HTMLDivElement> {
    const vertical = o.eje === 'y';
    const punto = (e: React.PointerEvent): number => (vertical ? e.clientY : e.clientX);
    const mover = (x: number): number => o.resolver(o.gesto.current!.ancho + o.signo * (x - o.gesto.current!.x), false);
    const terminar = (px: number): void => {
      const inicial = o.gesto.current!.ancho;
      o.gesto.current = null;
      o.fijar(px);
      if (px !== inicial) o.persistir(px);
    };
    // A cancelled or lost capture ends the drag where the last move left it.
    const soltar = (): void => { if (o.gesto.current !== null) terminar(o.valor); };
    return {
      onPointerDown: (e) => {
        if (e.button !== 0 || o.oculto) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        o.gesto.current = { x: punto(e), ancho: o.valor };
      },
      onPointerMove: (e) => { if (o.gesto.current !== null) o.fijar(mover(punto(e))); },
      onPointerUp: (e) => { if (o.gesto.current !== null) terminar(mover(punto(e))); },
      onPointerCancel: soltar,
      onLostPointerCapture: soltar,
      onDoubleClick: o.alternar,
      onKeyDown: (e) => {
        if (e.key === 'Enter') { e.preventDefault(); o.alternar(); return; }
        const [menos, mas] = vertical ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
        const paso = e.key === menos ? -16 : e.key === mas ? 16 : 0;
        if (paso === 0 || o.oculto) return;
        e.preventDefault();
        const px = o.resolver(o.valor + o.signo * paso, true);
        o.fijar(px);
        if (px !== o.valor) o.persistir(px);
      },
    };
  }

  /** Task ids of the IR: the heat map tints and labels tasks only (the result has no node types). */
  const tareasIr = useMemo(() => (ir === null ? [] : Object.keys(ir.nodes).filter((id) => ir.nodes[id]!.type === 'task')), [ir]);
  // Único punto donde se pinta o se limpia el overlay. Todo lo que puede cambiarlo —terminar una
  // corrida, elegir otro escenario, abrir otro `.bpmn`, mover el interruptor, remontar el lienzo—
  // pasa por aquí, y `cuellos` es idempotente, así que repetirlo no acumula nada. Lote M: it is the
  // Results heat map, so it shows in Results only (the modelling canvas stays clean), and never
  // under «Validate paths» (LILA-065), whose token walk does not mix with the tint.
  useEffect(() => {
    // El idioma está en las dependencias porque la etiqueta del overlay se escribe en el lienzo,
    // fuera de React: sin esto se quedaría en el idioma en el que se pintó (LILA-210).
    modelador?.cuellos(corrida === null ? null : { ...corrida, calor: { tareas: tareasIr } }, modo === 'resultados' && verCuellos && !rutasActivas);
  }, [modelador, corrida, verCuellos, modo, locale, tareasIr, rutasActivas]);
  // Lote M, C4 and C1: the Simulate layers of the canvas, from the panel's step on screen. The
  // percentages of every splitting gateway's outgoing flows are fields in Routes and text in the
  // other steps; under each element, the step's own parameter (`etiquetasPaso.ts`). Neither shows
  // outside Simulate, so they never meet the Results heat map. Both are idempotent, like `cuellos`.
  useEffect(() => {
    if (modelador === null) return;
    if (modo !== 'simular' || ir === null) {
      modelador.porcentajes?.(null);
      modelador.etiquetasPaso?.(null);
      return;
    }
    const delta = escenarios[escenarioId] ?? {};
    const { resuelto: r, error } = escenarioResuelto(escenarioId, escenarios);
    const resuelto = (error === null ? r : delta) as Record<string, unknown>;
    const referencia = delta['extends'];
    const padre = typeof referencia === 'string'
      ? (escenarioResuelto(resolveScenarioPath(escenarioId, referencia), escenarios).resuelto as Record<string, unknown>)
      : null;
    modelador.porcentajes?.(construirEtiquetas({
      ir,
      resuelto,
      editable: pasoVisible === 'routes',
      seleccion,
      onCambiar: (flujo, porcentaje) => { cambiarEscenario(escenarioId, escribirPorcentaje(delta, padre, flujo, porcentaje)); },
      // A field reports its flow, a text box outside Routes only its gateway (which opens Routes).
      onEnfocar: (compuerta, flujo) => { modelador.seleccionar?.(flujo ?? compuerta); },
    }));
    const run = resuelto['run'];
    const unidad = typeof run === 'object' && run !== null ? (run as Record<string, unknown>)['baseTimeUnit'] : undefined;
    modelador.etiquetasPaso?.(pasoVisible === null ? null : {
      paso: pasoVisible,
      resuelto,
      ir,
      unidad: esUnidadTiempo(unidad) ? unidad : 's',
      originalIds: ir.source.originalIds,
    });
    // `cambiarEscenario` is recreated every render and reads nothing stale that the deps miss.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelador, modo, ir, escenarios, escenarioId, seleccion, pasoVisible, locale]);
  // Lote M, C6: in Routes, the selected gateway's outgoing flows in the accent colour (design 1b).
  useEffect(() => {
    const canvas = modelador?.servicios.canvas;
    if (canvas === undefined) return;
    marcarSalientes(canvas, modo === 'simular' && pasoVisible === 'routes' ? flujosSalientes(ir, seleccion) : []);
  }, [modelador, modo, pasoVisible, ir, seleccion]);
  // «Validate paths» is a Model tool: leaving Model switches it off.
  useEffect(() => { if (modo !== 'modelar') setRutasActivas(false); }, [modo]);

  /**
   * Errores y avisos de ahora mismo (LILA-209): el lint del escenario activo —la misma lista
   * que cuenta la cabecera del panel de escenario, así que los dos números coinciden siempre—
   * más los que no cuelgan de ninguna figura: el diagnóstico del proyecto abierto y los avisos
   * de bpmn-js al importar.
   */
  /**
   * #455: a construct outside the simulated subset is a correct BPMN diagram while modelling, so
   * in Model it is a warning; in every other mode it is the error Run is going to raise. Run itself
   * is untouched: `simulationGate.ts` still fails with the engine's `E-NOSOP`.
   * #722: the structural errors of the same validation are listed too (`problemasDeModelo`).
   */
  /** Names of the unsupported elements, for the panel's headings (seams QA of #476). */
  const nombresModelo = useMemo(
    () => Object.fromEntries(erroresModelo.flatMap((p) => (p.name?.trim() ? [[p.id, p.name] as const] : []))),
    [erroresModelo],
  );
  const problemasModelo = useMemo<Problema[]>(() => problemasDeModelo(erroresModelo, modo === 'modelar'), [erroresModelo, modo]);

  const validacion = useMemo(
    () => {
      // Misma lista que la cabecera del panel de escenario: el fallo de la cadena `extends` va
      // delante de los problemas del delta sin resolver.
      const { resuelto, error } = escenarioResuelto(escenarioId, escenarios);
      // The messages of `problemasEscenario` are the engine's (zod and `validateScenario`) and
      // are shown verbatim; since #280 the engine is asked for them in the active locale.
      // A copy: the model's problems (#455) are appended to it, not to the lint's own list.
      const problemas = [...problemasEscenario(resuelto, ir, locale, otrosProcesos), ...problemasModelo];
      // ponytail (#409): an empty process («New») is not an error yet; the live reparse leaves its
      // `E-SIN-START`/`E-SIN-END` out (`erroresDeModeloEnVivo`) and Run says them.
      if (error !== null) problemas.unshift({ ruta: 'extends', mensaje: error, severidad: 'error' });
      // Sin figura: archivos ilegibles del proyecto, el diagrama que no abrió y los avisos de importar.
      // The list itself also goes to the Simulate dock's Warnings tab (#394).
      return { ...problemasPorElemento(problemas, { avisos: estado.avisos, errores: projectProblems.length + (estado.error === null ? 0 : 1) }), problemas };
    },
    // The locale is in the dependencies for two reasons now: `escenarioResuelto` calls
    // `strings()` inside and this `useMemo` caches the text it returned (LILA-210), and since
    // #280 it also picks the language of the engine messages. Without it a broken `extends` —and
    // the whole lint— would stay in the language it was resolved in.
    [escenarioId, escenarios, ir, otrosProcesos, estado.avisos, estado.error, projectProblems, locale, problemasModelo],
  );

  // Único punto donde se pintan o se quitan los marcadores. Cualquier cosa que cambie los
  // problemas —editar el escenario en el panel, editar el diagrama (revision -> `ir` nuevo),
  // abrir otro proyecto, cambiar de tema (lienzo remontado)— pasa por aquí, y
  // `Modelador.validacion` es idempotente. En «Validar rutas» (LILA-065) se apaga: los discos de
  // validación no se pintan sobre la animación de tokens.
  useEffect(() => {
    // Same reason as the overlay for carrying the locale: the `title` of the disc is written by
    // `ValidationMarkers` onto the canvas DOM. The messages inside are the engine's, and since
    // #280 `validacion` is already recomputed in the active locale (see the `useMemo` above).
    modelador?.validacion(rutasActivas ? null : validacion);
  }, [modelador, validacion, rutasActivas, locale]);

  useEffect(() => {
    if (modelador === null) return;
    return modelador.suscribir(['commandStack.changed'], () => {
      revisionRef.current += 1;
      setRevision(revisionRef.current);
      setReparseando(true);
      cancelarCorrida();
      setCorrida(null);
    });
  }, [modelador]);

  useEffect(() => () => { enVuelo.current?.abort(); }, []);

  // Reparsear la revisión reciente, sin aceptar un parseo anterior que termine tarde.
  useEffect(() => {
    if (modelador === null) return;
    let vivo = true;
    const timer = setTimeout(() => {
      // `validateBpmnModel` is `parseBpmn` plus the engine's `validate()`, and never throws for an
      // invalid model: its `ir` is the same one `parseBpmn` returns (#455).
      // #546: the process the scenarios target is the one shown and run, wherever its pool is.
      const scenarios = Object.values(escenariosVivos.current);
      void modelador.exportar().then((xml) => validateBpmnModel(xml, { locale, scenarios, called: llamadosRef.current })).then((informe) => {
        if (!vivo) return;
        setIr(informe.ir); setOtrosProcesos(informe.elsewhere);
        // Unsupported elements never enter the IR, so the panel cannot read their name from it:
        // it comes from the canvas (seams QA of #476, E2 × E5).
        // #722: every error Run would raise for this model, not only `E-NOSOP`.
        const errores = erroresDeModeloEnVivo(informe);
        const ids = new Set(errores.filter((p) => p.code === 'E-NOSOP').map((p) => p.id));
        const nombres = new Map(modelador.servicios.elementRegistry.filter((el) => el.id !== undefined && ids.has(el.id)).map((el) => [el.id, el.businessObject?.name]));
        setErroresModelo(errores.map((p) => { const name = nombres.get(p.id); return name === undefined ? p : { ...p, name }; }));
      }).catch(() => { if (vivo) { setIr(null); setErroresModelo([]); setReparseando(false); } });
    }, 150);
    return () => { vivo = false; clearTimeout(timer); };
    // The locale reparses because the model's messages are the engine's, in the active language.
  }, [modelador, procesoId, revision, locale]);

  /**
   * #420: a start or task drawn on the canvas gets `defaultElement` in each BASE scenario (the
   * ones without `extends`), so a process built from «New» runs with numbers. Only nodes new
   * against the previous IR, only entries that do not exist, and only the first start with
   * arrivals (`triggerCount` or `interTriggerTimer`). A seeded node that goes away (delete, ⌘Z) takes its untouched seed with it: an entry
   * for an id that is not in the model is E-ELEMENTO-DESCONOCIDO and would block Run.
   * #534: a node that comes back (⌘Z of a delete, a pool's process simulated again) is not new: it
   * gets back the seed it took away, and one that never had a seed gets none.
   * ponytail: «untouched» is a JSON.stringify comparison with the seed and the seeds are tracked per
   * id, not per scenario; an edit reverted by hand in another key order counts as edited. Move to a
   * per-scenario record with a structural equal if that ever matters.
   */
  const nodosVistos = useRef<Set<string> | null>(null);
  const sembrados = useRef(new Map<string, Record<string, unknown>>());
  /** Every node id seen since the project was opened, the baseline included. */
  const conocidos = useRef(new Set<string>());
  useEffect(() => {
    // #431: batched with the seeding below, so a waiting Run sees the seeded scenarios.
    setReparseando(false);
    if (ir === null) return;
    const vistos = nodosVistos.current;
    nodosVistos.current = new Set(Object.keys(ir.nodes));
    const vuelven = new Set([...nodosVistos.current].filter((id) => conocidos.current.has(id)));
    for (const id of nodosVistos.current) conocidos.current.add(id);
    // The first IR after opening a project is only a baseline: opening never modifies it.
    if (vistos === null) return;
    const nuevos = Object.keys(ir.nodes).filter((id) => !vistos.has(id));
    // A seed stays known while its node is away, so the node gets it back if it returns.
    const idos = [...sembrados.current.keys()].filter((id) => vistos.has(id) && !(id in ir.nodes));
    if (nuevos.length === 0 && idos.length === 0) return;
    const igual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
    for (const [archivo, escenario] of Object.entries(escenarios)) {
      if (escenario['extends'] !== undefined) continue;
      const elements = { ...(escenario['elements'] as Record<string, Record<string, unknown>> | undefined) };
      let cambio = false;
      for (const id of idos) {
        if (id in elements && igual(elements[id], sembrados.current.get(id))) { delete elements[id]; cambio = true; }
      }
      for (const id of nuevos) {
        const type = ir.nodes[id]!.type;
        if ((type !== 'start' && type !== 'task') || elements[id] !== undefined) continue;
        if (vuelven.has(id) && !sembrados.current.has(id)) continue;
        if (type === 'start' && Object.entries(elements).some(([otro, e]) => ir.nodes[otro]?.type === 'start' && (e['triggerCount'] !== undefined || e['interTriggerTimer'] !== undefined))) continue;
        elements[id] = vuelven.has(id) ? structuredClone(sembrados.current.get(id)!) : defaultElement(type);
        sembrados.current.set(id, elements[id]);
        cambio = true;
      }
      if (cambio) cambiarEscenario(archivo, { ...escenario, elements });
    }
    // Only a new IR is a new diagram; `escenarios` is read as it is when the diagram changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ir]);

  useEffect(() => {
    void preferencias().then(async (raw) => {
      const guardadas = raw && typeof raw === 'object' ? raw : {};
      const mios = saneaTemas(guardadas.temas);
      setTemas(mios);
      // Un tema del usuario que sigue en la lista vale como elección; si no, se cae al integrado
      // (o al Lila del esquema del sistema, sin guardarlo), igual que con un id de tema borrado.
      // #472: a slot that names a deleted or unknown theme falls back to that scheme's Lila theme.
      const r = ranurasGuardadas(guardadas);
      const enRanura = (v: string, defecto: TemaId): string => temaDe(v, mios)?.id ?? valido(v, temaIds(), defecto);
      ranurasRef.current = { claro: enRanura(r.claro, 'lila-light'), oscuro: enRanura(r.oscuro, 'lila-dark') };
      setRanuras(ranurasRef.current);
      const sigue = guardadas.seguirSistema !== false;
      setSeguir(sigue);
      avisoVisto.current = guardadas.avisoSeguirSistema === true;
      const id = sigue
        ? ranurasRef.current[sistemaOscuro() ? 'oscuro' : 'claro']
        : temaDe(guardadas.tema ?? '', mios)?.id ?? valido(guardadas.tema, temaIds(), temaPorDefecto());
      setTemaId(id);
      setDensidad(valido(guardadas.densidad, DENSIDAD_IDS, 'normal'));
      setAvanzado(guardadas.avanzado === true);
      if (typeof guardadas.panelAncho === 'number') setPanelAncho(anchoPanel(guardadas.panelAncho));
      if (typeof guardadas.paletaAncho === 'number') setPaletaAncho(limitar(guardadas.paletaAncho, PALETA_MIN, PALETA_MAX));
      if (typeof guardadas.dockAlto === 'number') setDockAlto(limitar(guardadas.dockAlto, DOCK_MIN, DOCK_MAX));
      panelesRef.current = sanearPaneles(guardadas.paneles);
      setPaneles(panelesRef.current);
      geomEscenario.current = guardadas.ventanaEscenario;
      geomResultados.current = guardadas.ventanaResultados;
      // Un valor guardado que ya no vale —de una versión anterior, o de un `estado.json` tocado a
      // mano— cae en `auto`, que es arrancar en el idioma del sistema.
      const preferido = valido(guardadas.idioma, PREFERENCIAS, 'auto');
      setIdioma(preferido);
      setLocale(preferido);
      setStartupLocale(document.documentElement.lang);
      try {
        const t = temaDe(id, mios)?.tema ?? (await cargarTema(id as TemaId));
        aplicarTema(t);
        setDecoratedTheme(id === 'montana' ? id : undefined);
        setTema(t);
      } catch (e: unknown) {
        // Un tema roto no puede dejar la app en blanco: se avisa y se sigue con Eva-01, que
        // es lo que `tokens.css` trae por defecto.
        setAvisoTema(e instanceof Error ? e.message : String(e));
        setTema(null);
      }
    }).catch(() => {
      // Malformed preferences must not leave the initial canvas permanently unmounted.
      setTema(null);
    });
    // Solo al arrancar; los cambios posteriores pasan por `cambiarTema` y por el selector de densidad.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // `density` es un token del tema (`applyTheme` lo reescribe), así que la preferencia se
  // vuelve a aplicar encima cada vez que cambia el tema.
  useEffect(() => {
    document.documentElement.style.setProperty('--density', densidad);
    // `tema === undefined` es "las preferencias todavía no se han leído": guardar aquí antes de
    // eso escribiría el valor de fábrica encima del que hay en disco.
    if (tema !== undefined) recordar({ densidad });
  }, [densidad, tema]);

  /**
   * Único punto donde se aplica un tema: el integrado se pide por `fetch` y el del usuario sale de
   * `lista` (LILA-114), que se pasa a mano porque quien acaba de editarla todavía no la ve en el
   * estado de React. Applies without persisting anything — the system-scheme listener (#472) goes
   * through here too, and an automatic switch is not a choice. `alAplicar` runs only once applied,
   * and synchronously for a user theme (no `fetch`), which is what callers persist in.
   */
  async function aplicarTemaId(id: string, lista: readonly TemaGuardado[] = temas, alAplicar?: () => void): Promise<void> {
    const idAplicado = id === '' ? temaPorDefecto() : id;
    try {
      const t = esDelUsuario(idAplicado) ? temaDe(idAplicado, lista)?.tema : await cargarTema(idAplicado as TemaId);
      if (t === undefined) return;
      aplicarTema(t);
      setDecoratedTheme(idAplicado === 'montana' ? idAplicado : undefined);
      // El lienzo NO se remonta (LILA-113): `repintar` relee los tokens en el renderer vivo de
      // bpmn-js y redibuja las figuras, así que la pila de deshacer y la selección siguen ahí.
      modelador?.repintar();
      setTema(t);
      setAvisoTema(null);
      setTemaId(idAplicado);
      alAplicar?.();
    } catch (e: unknown) {
      setAvisoTema(e instanceof Error ? e.message : String(e));
    }
  }

  /** Saves both slots together (see `ranurasGuardadas`), only when one changed. */
  function guardarRanuras(nuevas: Ranuras): void {
    if (nuevas.claro === ranurasRef.current.claro && nuevas.oscuro === ranurasRef.current.oscuro) return;
    ranurasRef.current = nuevas;
    setRanuras(nuevas);
    recordar({ temaClaro: nuevas.claro, temaOscuro: nuevas.oscuro });
  }

  /** Settings → Appearance's «Light theme»/«Dark theme» (#472): applied at once if it is the current scheme's. */
  function cambiarRanura(esquema: keyof Ranuras, id: string): void {
    guardarRanuras({ ...ranurasRef.current, [esquema]: id === '' ? RANURAS_DEFECTO[esquema] : id });
    if (seguir && esquema === (sistemaOscuro() ? 'oscuro' : 'claro')) void aplicarTemaId(ranurasRef.current[esquema]);
  }

  /**
   * The user picks a theme. `tema` keeps being saved as the explicit choice (it rules when the
   * system is not followed); while following, the pick also lands in the current scheme's slot, so
   * it shows at once and survives the next switch.
   */
  async function seleccionarTema(id: string, lista: readonly TemaGuardado[] = temas): Promise<void> {
    // '' means "no explicit choice, follow the system" (Appearance's delete button, #422 QA S1):
    // resolve it to a concrete Lila id to actually apply and show in the selector, but persist the
    // ORIGINAL `id` — so '' — instead of the resolved one. Persisting the resolved id would freeze
    // the app on today's OS scheme, since `preferencias()` would read that concrete id back as an
    // explicit choice on every future launch, even after the OS scheme changes.
    const idAplicado = id === '' ? temaPorDefecto() : id;
    const cambia = idAplicado !== temaId;
    await aplicarTemaId(id, lista, () => {
      if (cambia) recordar({ tema: id });
      if (seguir) guardarRanuras({ ...ranurasRef.current, [sistemaOscuro() ? 'oscuro' : 'claro']: idAplicado });
    });
  }

  /**
   * The «Follow the system theme» toggle (#472). Off freezes `restaurar` (by default the theme on
   * screen) as the explicit choice; on applies the current scheme's slot.
   */
  function cambiarSeguir(on: boolean, restaurar: string = temaId): void {
    setSeguir(on);
    if (on) {
      recordar({ seguirSistema: true });
      void aplicarTemaId(ranurasRef.current[sistemaOscuro() ? 'oscuro' : 'claro']);
    } else {
      recordar({ seguirSistema: false, tema: restaurar });
      if (restaurar !== temaId) void aplicarTemaId(restaurar);
    }
  }

  // #472: while following, a switch of the OS scheme applies the other slot. The first automatic
  // switch ever asks once whether to keep it (`avisoSeguirSistema`); the flag is saved as soon as
  // the prompt shows, so reloading without answering does not ask again. In Electron the renderer
  // sees the OS scheme through `nativeTheme` (its `themeSource` stays 'system').
  const temaListo = tema !== undefined;
  useEffect(() => {
    if (!seguir || !temaListo || typeof window.matchMedia !== 'function') return undefined;
    const consulta = window.matchMedia('(prefers-color-scheme: dark)');
    const alCambiar = (e: MediaQueryListEvent): void => {
      const id = ranurasRef.current[e.matches ? 'oscuro' : 'claro'];
      if (id === temaId) return;
      const anterior = temaId;
      void aplicarTemaId(id, temas, () => {
        // Another switch while the prompt is still open only updates what it says.
        if (avisoVisto.current) { setAvisoSistema((a) => (a === null ? a : { ...a, oscuro: e.matches })); return; }
        avisoVisto.current = true;
        recordar({ avisoSeguirSistema: true });
        setAvisoSistema({ anterior, oscuro: e.matches });
      });
    };
    consulta.addEventListener('change', alCambiar);
    return () => consulta.removeEventListener('change', alCambiar);
    // `aplicarTemaId` reads `temas` and `modelador`: re-subscribing with them keeps it current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seguir, temaListo, temaId, temas, modelador]);

  /**
   * Cambiar de idioma no recarga nada: `setLocale` avisa a todos los componentes suscritos con
   * `useStrings()` y el árbol se repinta con el catálogo nuevo. El lienzo no se remonta (la pila
   * de deshacer y la selección siguen ahí); lo imperativo —el `title` del minimapa, la animación
   * de tokens, el overlay de cuellos— lo rehacen sus efectos con el idioma en las dependencias.
   */
  function cambiarAvanzado(valor: boolean): void {
    setAvanzado(valor);
    recordar({ avanzado: valor });
  }

  function cambiarIdioma(preferido: Preferencia): void {
    setIdioma(preferido);
    setLocale(preferido);
    recordar({ idioma: preferido });
  }

  /**
   * Lo que Apariencia devuelve: la lista nueva de temas del usuario y cuál queda activo. Guardar y
   * aplicar en la misma llamada es lo que hace que editar un token sea la vista previa —la app
   * entera se repinta— sin que el editor tenga que conocer `applyTheme`.
   */
  function guardarTemas(lista: readonly TemaGuardado[], seleccion: string = temaId): void {
    setTemas(lista);
    recordar({ temas: lista });
    // #472: a slot that pointed at a deleted user theme falls back to its Lila default.
    const vigente = (id: string, defecto: string): string => (esDelUsuario(id) && temaDe(id, lista) === undefined ? defecto : id);
    guardarRanuras({ claro: vigente(ranurasRef.current.claro, RANURAS_DEFECTO.claro), oscuro: vigente(ranurasRef.current.oscuro, RANURAS_DEFECTO.oscuro) });
    void seleccionarTema(seleccion, lista);
  }

  /**
   * Único despachador de acciones globales: los atajos del navegador y el menú nativo de Electron
   * (`window.lila.onMenu`) llaman a lo mismo que los botones de la barra.
   */
  function ejecutar(accion: MenuAction): void {
    if (accion === 'ajustes') { if (!karaoke && !ajustesDialog.current?.open) ajustesDialog.current?.showModal(); }
    else if (accion === 'acerca') abrirAcerca();
    else if (accion === 'reportarProblema') abrirReporte();
    else if (accion === 'nuevo') void projectAction('new');
    else if (accion === 'abrir') void projectAction('open');
    else if (accion === 'abrirArchivo') void projectAction('openFile');
    else if (accion === 'importarBpmn') void projectAction('bpmn');
    else if (accion === 'guardar') void guardar();
    else if (accion === 'guardarComo') void guardar(true);
    else if (accion === 'guardarComoCarpeta') void guardar(true, true);
    else if (accion === 'exportarSvg') void exportarImagen('svg');
    else if (accion === 'exportarPng') void exportarImagen('png');
    else if (accion === 'exportarPdf') void exportarImagen('pdf');
    else if (accion === 'exportarDocx') void exportarDocumento('docx');
    else if (accion === 'exportarHtml') void exportarDocumento('html');
    // A shortcut the native menu owns (#413): same handlers as the keyboard; unknown ids are ignored.
    else if ('atajo' in accion) { if (Object.hasOwn(atajosRef.current, accion.atajo) && !bloqueado()) atajosRef.current[accion.atajo as AtajoPropio](); }
    else void projectAction({ recent: accion.openRecent });
  }
  const ejecutarRef = useRef(ejecutar);
  ejecutarRef.current = ejecutar;

  /**
   * `onToggle` of the bar's dropdowns — File (#411, in both modes) and View (#412): on opening it
   * closes the other one, arms the click-outside listener and, for File in desktop mode, asks the
   * bridge for the recents (so the dropdown shows the up-to-date list, not whatever was there when
   * the app started); on closing — or on reopening, in case the previous close never fired
   * `toggle` — it removes that listener. `<details>` has no built-in click-outside close (that's a
   * `<dialog>`/popover feature); `Esc` is still handled by each dropdown's `onKeyDown`.
   */
  function alternarMenu(e: React.SyntheticEvent<HTMLDetailsElement>): void {
    const el = e.currentTarget;
    // `toggle` fires late: when one dropdown opens and closes the other, the other's «closed»
    // event arrives after this one armed its listener. A closing dropdown may only remove the
    // listener it armed itself (seams QA of #433, S1b).
    const armado = cerrarMenuFuera.current;
    if (armado !== null && (el.open || armado.menu === el)) {
      document.removeEventListener('pointerdown', armado.cerrar);
      cerrarMenuFuera.current = null;
    }
    if (!el.open) return;
    for (const otro of document.querySelectorAll<HTMLDetailsElement>('.barra > details[open]')) {
      if (otro !== el) otro.open = false;
    }
    if (DESKTOP && el.classList.contains('menu-archivo')) void window.lila?.listRecents().then(setRecientesMenu).catch(() => setRecientesMenu([]));
    const cerrar = (ev: PointerEvent): void => {
      if (el.contains(ev.target as Node)) return;
      el.open = false;
      document.removeEventListener('pointerdown', cerrar);
      if (cerrarMenuFuera.current?.cerrar === cerrar) cerrarMenuFuera.current = null;
    };
    cerrarMenuFuera.current = { menu: el, cerrar };
    document.addEventListener('pointerdown', cerrar);
  }
  useEffect(() => window.lila?.onMenu((a) => ejecutarRef.current(a)), []);

  /** Only a sane size counts: a window already gone reports zeros. */
  function recordarGeometria(geometria: Geometria, clave: 'ventanaEscenario' | 'ventanaResultados' = 'ventanaEscenario'): void {
    if (!geometriaValida(geometria)) return;
    (clave === 'ventanaEscenario' ? geomEscenario : geomResultados).current = geometria;
    recordar({ [clave]: geometria });
  }
  /** Detach the scenario panel (design 2c). A blocked popup leaves it docked and says why. */
  function desacoplar(): void {
    const ventana = abrirVentanaFlotante('lila-escenario', geomEscenario.current);
    if (ventana === null) { setIoError(S.app.ventanaBloqueada); return; }
    setVerConVentana(false);
    setVentanaEscenario(ventana);
  }
  /** Back to the panel. Idempotent: the child's own `pagehide` lands here too. */
  function acoplar(): void {
    const ventana = ventanaEscenario;
    if (ventana === null) return;
    if (!ventana.closed) { recordarGeometria(geometriaDe(ventana)); ventana.close(); }
    setVentanaEscenario(null);
    window.focus();
    toggleEscenario.current?.focus();
  }
  /** Detach the Results view (#395). It shows whatever run is current, so a new run updates it. */
  function desacoplarResultados(): void {
    const ventana = abrirVentanaFlotante('lila-resultados', geomResultados.current);
    if (ventana === null) { setIoError(S.app.resultadosBloqueada); return; }
    setVentanaResultados(ventana);
  }
  /** Idempotent, like `acoplar`: the child's own `pagehide` lands here too. */
  function acoplarResultados(): void {
    const ventana = ventanaResultados;
    if (ventana === null) return;
    if (!ventana.closed) { recordarGeometria(geometriaDe(ventana), 'ventanaResultados'); ventana.close(); }
    setVentanaResultados(null);
    window.focus();
    toggleResultados.current?.focus();
  }
  /**
   * Command palette (#410). Not while a file operation holds the app (`ioBusy`: the canvas and the
   * rail are inert), nor over another modal, the welcome screen or the karaoke: those own the
   * keyboard until they close.
   */
  function abrirPaleta(desdeHija = false): void {
    if (ioBusy || karaoke || document.querySelector('dialog[open], .bienvenida') !== null) return;
    // ponytail: from the detached scenario window the palette opens in the main one. A browser
    // ignores `focus()` on another window (QA of #438, headed Chrome), so there it would open
    // unseen while the typing kept going to the child: in the browser ⌘K from the child does
    // nothing. Electron honours `focus()`. Ceiling: render the palette inside the child window.
    if (desdeHija) {
      if (!DESKTOP) return;
      window.focus();
    }
    setPaletaAbierta(true);
  }
  const abrirPaletaRef = useRef(abrirPaleta);
  abrirPaletaRef.current = abrirPaleta;
  /** Set while `teclasHija` dispatches, so the `paleta` handler knows to raise the main window. */
  const desdeHija = useRef(false);
  /** The palette's rows, built when it opens: the canvas elements are read at that moment. */
  function comandosPaleta(): Comando[] {
    const irAModo = (m: ModoId): void => elegirModo(m);
    const elementos: Comando[] = serviciosDe(modelador)?.elementRegistry.filter((el) =>
      // Roots have no parent: the process, the collaboration and each collapsed sub-process's plane.
      el.id !== undefined && el.labelTarget === undefined && el.parent !== undefined
      && !(el.waypoints !== undefined && !el.businessObject?.name))
      .map((el): Comando => ({
        grupo: 'elementos', nombre: el.businessObject?.name || el.businessObject?.text || el.id!, id: el.id!, tipo: nombreDeTipo(el.type ?? ''),
        elegir: () => {
          // Comparing hides the canvas behind the two maps; it has to be on screen before the focus.
          if (comparando) flushSync(() => setComparacion(null));
          modelador?.seleccionar?.(el.id!, { centrar: true });
          modelador?.enfocar?.();
        },
      })) ?? [];
    const libre = !ioBusy && modelador !== null;
    // Zoom, fit and rename act on the canvas, hidden while comparing (the keys skip it too).
    const conLienzo = modelador !== null && !comparando;
    const corriendo = sim.tipo === 'simulando';
    // The actions are the app's own entries of the shortcut map (#413), with the same labels the
    // Settings → Shortcuts table prints and the same handlers the keys run; modes are their own
    // group above, and the focus-moving keys make no sense from a palette.
    const teclaDe = (id: AtajoId): string | undefined => {
      const a = atajoPorId(id);
      return a.soloDesktop && !DESKTOP ? undefined : etiqueta(a, MAC);
    };
    const accion = (id: AtajoPropio, cuando = true): Comando | false =>
      cuando && { grupo: 'acciones', nombre: S.atajos[id], tecla: teclaDe(id), elegir: () => atajosRef.current[id]() };
    const acciones: (Comando | false)[] = [
      accion('nuevo', libre), accion('abrir', libre), accion('guardar', libre), accion('guardarComo', libre),
      accion('imprimir', modelador !== null),
      accion('ejecutar', libre && !corriendo), accion('cancelar', corriendo),
      accion('zoomMas', conLienzo), accion('zoomMenos', conLienzo), accion('ajustarVista', conLienzo), accion('renombrar', conLienzo),
      ...ALINEAR_IDS.map((id) => accion(id, puedeAlinear(id))),
      accion('reproducir', modo === 'resultados' && !comparando && replay !== null),
      accion('izquierda'), accion('derecha'), accion('diagramas'), accion('estado'), accion('dock', modo === 'resultados' && !comparando),
      // Validate paths (LILA-065) lost its mode (Lote M): a Model tool, here and over the canvas.
      modelador !== null && { grupo: 'acciones', nombre: S.c5.validarRutas, elegir: () => { elegirModo('modelar'); setRutasActivas(true); } },
      accion('ajustes'),
      // The exports have no key of their own (#451): the File menu's entries, reachable from here too.
      modelador !== null && { grupo: 'acciones', nombre: (DESKTOP ? S.app.menuEscritorio : S.app).exportarSvg, elegir: () => ejecutar('exportarSvg') },
      modelador !== null && { grupo: 'acciones', nombre: (DESKTOP ? S.app.menuEscritorio : S.app).exportarPng, elegir: () => ejecutar('exportarPng') },
      DESKTOP && modelador !== null && { grupo: 'acciones', nombre: S.app.menuEscritorio.exportarPdf, elegir: () => ejecutar('exportarPdf') },
      modelador !== null && { grupo: 'acciones', nombre: (DESKTOP ? S.app.menuEscritorio : S.app).exportarDocx, elegir: () => ejecutar('exportarDocx') },
      modelador !== null && { grupo: 'acciones', nombre: (DESKTOP ? S.app.menuEscritorio : S.app).exportarHtml, elegir: () => ejecutar('exportarHtml') },
      libre && { grupo: 'acciones', nombre: S.app.importarBpmn, elegir: () => ejecutar('importarBpmn') },
      { grupo: 'acciones', nombre: S.app.acercaDe, elegir: () => ejecutar('acerca') },
      { grupo: 'acciones', nombre: S.app.reportarProblema, elegir: () => ejecutar('reportarProblema') },
    ];
    return [
      ...elementos,
      ...Object.keys(escenarios).map((id): Comando => ({
        grupo: 'escenarios', nombre: etiquetaEscenario(id, escenarios), elegir: () => { elegirEscenario(id); irAModo('simular'); },
      })),
      // Compare (Lote M): from anywhere, straight to Results compared with that scenario.
      ...opcionesComparar.map((o): Comando => ({ grupo: 'escenarios', nombre: S.c5.compararConEscenario(o.nombre), elegir: () => compararCon(o.id) })),
      ...MODO_IDS.map((m): Comando => ({ grupo: 'modos', nombre: S.app.modos[m], tecla: teclaDe(`modo:${m}`), elegir: () => irAModo(m) })),
      ...acciones.filter((a): a is Comando => a !== false),
    ];
  }

  /**
   * Opens the About window (#408), centred over the app, or focuses it if it is already open.
   * Like `desacoplar`, only from a click or a menu action: popup blockers need the gesture.
   */
  function abrirAcerca(): void {
    if (karaoke) return;
    if (ventanaAcerca !== null && !ventanaAcerca.closed) { ventanaAcerca.focus(); return; }
    const ventana = abrirVentanaFlotante('lila-acerca', {
      width: 440,
      height: 600,
      x: Math.round(window.screenX + (window.outerWidth - 440) / 2),
      y: Math.round(window.screenY + (window.outerHeight - 600) / 2),
    });
    if (ventana === null) { setIoError(S.app.acercaBloqueada); return; }
    setVentanaAcerca(ventana);
  }
  /** Idempotent: the child's own `pagehide` lands here too. Unmounting `About` resets its egg. */
  function cerrarAcerca(): void {
    if (ventanaAcerca !== null && !ventanaAcerca.closed) ventanaAcerca.close();
    setVentanaAcerca(null);
    window.focus();
  }
  const acoplarRef = useRef(acoplar);
  acoplarRef.current = () => { acoplar(); acoplarResultados(); };
  // Another project (or the app going away) docks the windows: they showed the previous one.
  useEffect(() => () => acoplarRef.current(), [projectId]);

  /**
   * Abrir un `.bpmn` por asociación de archivo (LILA-072) y arranque en frío (LILA-074), o un
   * `.lila` por la misma puerta (issue #378): main captura la ruta —doble clic, `open-file` de
   * macOS, argumento de línea de comandos—, autoriza su carpeta y la entrega por
   * `pendingOpenPath()` (lo que llegó antes de que la ventana pudiera recibirla; se consume una
   * vez) o por `onOpenPath` (con la app ya corriendo). Las dos entran por la MISMA puerta que
   * «Abrir reciente», la única que abre una carpeta ya autorizada sin selector, llevando
   * `ruta.file` CUANDO existe: se abre EL `.bpmn` pulsado, no un `model.bpmn` fijo. `ruta.file` NO
   * existe para un `.lila` (`ruta.dir` es entonces la ruta del propio archivo, no una carpeta que
   * recorrer — ver el JSDoc de `OpenPathRequest` en `bridge.ts`) y no debe reenviarse: forwarding
   * incondicional dejaba `DesktopStore.activeModelFile` con un nombre `.lila`, y el siguiente
   * guardado normal reventaba en `lila:writeProject`/`requireBpmnName`.
   * ponytail: la carpeta del archivo sigue siendo el proyecto (escenarios y corridas salen de
   * ahí); un `.bpmn` suelto abre como proyecto sin escenarios y se coloca con «Guardar como».
   */
  function abrirRuta(ruta: OpenPathRequest): void {
    // El lienzo aún no existe: `projectAction` no haría nada y la ruta se perdería (hallazgo 3 del
    // QA). Se guarda y la abre el efecto de abajo en cuanto haya modelador.
    if (modelador === null) { rutaPendiente.current = ruta; return; }
    // Con una E/S en curso o el diálogo de cambios sin guardar abierto, `projectAction` saldría en
    // silencio o pisaría la acción pendiente (hallazgos 4 y 5): mejor decirlo — el banner se pinta
    // también dentro del diálogo. Sin `ruta.file` (un `.lila`), `ruta.dir` YA es la ruta completa
    // del archivo pulsado (ver el JSDoc de `OpenPathRequest` en `bridge.ts`): se le recorta a solo
    // el nombre, igual que el `.bpmn` de al lado, en vez de mostrar la ruta entera en el aviso.
    if (ioLock.current || pendingAction !== null) {
      setIoError(S.app.errorAbrirOcupado(ruta.file ?? ruta.dir.split(/[\\/]/).pop() ?? ruta.dir));
      return;
    }
    void projectAction(ruta.file === undefined ? { recent: ruta.dir } : { recent: ruta.dir, file: ruta.file });
  }
  const abrirRutaRef = useRef(abrirRuta);
  abrirRutaRef.current = abrirRuta;

  /**
   * #572 (ADR-031): a `.lila` double-clicked in the system opens the installed PWA, which hands it
   * over through `window.launchQueue` (the manifest's `file_handlers`). It goes through the same
   * door as Open — `projectAction`, unsaved-changes prompt included. Before the canvas exists it
   * waits like `rutaPendiente`; while the dialog of unsaved changes is up it says so, like a
   * double-click on the desktop; while another open or save holds the lock (the session restored
   * at startup, typically) it waits for it instead, since that is no choice the user made.
   */
  function abrirLanzado(handle: FileSystemFileHandle, intentos = 0): void {
    if (modelador === null) { lanzadoPendiente.current = handle; return; }
    if (pendingAction !== null) { setIoError(S.app.errorAbrirOcupado(handle.name)); return; }
    if (ioLock.current || respuestaPerdida.current !== null) {
      // Up to 30 s (a save dialog left open, a slow restore); then say so instead of waiting forever.
      if (intentos >= 100) { setIoError(S.app.errorAbrirOcupado(handle.name)); return; }
      setTimeout(() => abrirLanzadoRef.current(handle, intentos + 1), 300);
      return;
    }
    void projectAction({ lanzado: handle });
  }
  const abrirLanzadoRef = useRef(abrirLanzado);
  abrirLanzadoRef.current = abrirLanzado;
  useEffect(() => {
    // Chromium calls the consumer for every launch, also a plain one with no files.
    (window as { launchQueue?: LaunchQueue }).launchQueue?.setConsumer(({ files }) => {
      const handle = files.find((f): f is FileSystemFileHandle => f.kind === 'file');
      if (handle !== undefined) abrirLanzadoRef.current(handle);
    });
  }, []);
  useEffect(() => {
    const handle = lanzadoPendiente.current;
    if (modelador === null || handle === null) return;
    lanzadoPendiente.current = null;
    abrirLanzadoRef.current(handle);
  }, [modelador]);

  /** The autosave copy the user chose to restore (#459), waiting for the canvas like `rutaPendiente`. */
  const copiaPendiente = useRef<Uint8Array | null>(null);
  /**
   * Opens the recovery copy DIRTY and with no file behind it (`saved = false`, and the store has
   * no folder yet on this launch): the first Save goes through «Save as», so the user's own file is
   * never overwritten without them choosing it.
   * ponytail: the copy does not remember where the project came from, so Save cannot go back to
   * it; upgrade path: store the source path in the copy and re-authorize it in main on restore.
   */
  function restaurarCopia(copia: Uint8Array): void {
    if (modelador === null) { copiaPendiente.current = copia; return; }
    // An open or save the user started while main was still handing the copy over goes first.
    const soltar = tomarIoLock();
    if (soltar === null) { setTimeout(() => restaurarCopiaRef.current(copia), 300); return; }
    void (async () => activate(readLila(copia), false, tokenRef.current))()
      .catch((error: unknown) => {
        setIoError(S.app.errorCopiaRecuperacion(error instanceof Error ? error.message : String(error)));
        // An unreadable copy must not come back on every launch: a clean document makes main
        // delete it (the offer is answered by now). The welcome screen takes the startup's place.
        adapter?.setDirty?.(false);
        setBienvenida(true);
      })
      .finally(soltar);
  }
  const restaurarCopiaRef = useRef(restaurarCopia);
  restaurarCopiaRef.current = restaurarCopia;
  useEffect(() => {
    const abrir = (ruta: OpenPathRequest): void => abrirRutaRef.current(ruta);
    const lila = window.lila;
    const unsubscribe = lila?.onOpenPath(abrir);
    if (lila !== undefined) void (async () => {
      // The recovery offer comes first (#459). `pendingOpenPath` is still asked for: it is the
      // handshake that lets main forward later double-clicks. A file double-clicked on this same
      // launch then meets the restore in progress and says so (`errorAbrirOcupado`).
      const copia = await lila.takeRecovery?.().catch(() => null) ?? null;
      if (copia !== null) restaurarCopiaRef.current(copia);
      const ruta = await lila.pendingOpenPath();
      if (ruta !== null) abrir(ruta); else if (copia === null) setBienvenida(true);
    })();
    return unsubscribe;
  }, []);
  useEffect(() => {
    if (bienvenida) void adapter?.listRecents?.().then(setRecientes).catch(() => setRecientes([]));
  }, [bienvenida, adapter]);
  // Before the pending path below: the restore takes the I/O lock first.
  useEffect(() => {
    const copia = copiaPendiente.current;
    if (modelador === null || copia === null) return;
    copiaPendiente.current = null;
    restaurarCopiaRef.current(copia);
  }, [modelador]);
  useEffect(() => {
    const ruta = rutaPendiente.current;
    if (modelador === null || ruta === null) return;
    rutaPendiente.current = null;
    abrirRutaRef.current(ruta);
  }, [modelador]);

  /**
   * Corre el escenario elegido sobre lo que hay en el lienzo **ahora**: se exporta el XML y se
   * vuelve a parsear, así una tarea recién añadida entra en la simulación sin recargar nada. El
   * `ir.source.originalIds` que sale de ahí es el que deja al overlay pintar sobre los ids que
   * bpmn-js conoce cuando el archivo traía ids no-NCName (ver `BottleneckOverlay.ts`).
   */
  async function simular(objetivo: string = escenarioId, paraComparar = false): Promise<void> {
    if (modelador === null) return;
    // A label being typed (bpmn-js opens the editor on every append) is committed first, so Run
    // waits for that edit too instead of losing it and its own results to it (QA S1 of #507).
    // The same for a form field still being typed in (#509): `confirmarEdicionEnCurso`.
    confirmarEdicionEnCurso(serviciosDe(modelador)?.directEditing);
    // A comparison side waits for the reparse by itself (its effect re-runs when it settles).
    if (reparseandoRef.current) { if (!paraComparar) setEjecutarPendiente(true); return; }
    cancelarCorrida();
    const control = new AbortController();
    enVuelo.current = control;
    setSim({ progreso: null, tipo: 'simulando' });
    if (paraComparar) { setFallaComparar(null); setPausaComparar(null); }
    ladoEnVuelo.current = paraComparar ? objetivo : null;
    let ok = false;
    try {
      const modelRevision = revisionRef.current;
      const scenarioRevision = scenarioRevisions[objetivo] ?? 0;
      const xml = await modelador.exportar();
      // The language is decided when the run starts and travels with it: a run already stored
      // keeps the language it was produced in (its warnings are data, not text that is repainted).
      // A scenario lives (or will after «Save As») next to the project's `model.bpmn`, also for a
      // loose `ventas.bpmn` (#610); one that names the loose file itself (a CLI-style folder) runs too.
      const { ir, scenario, warnings } = await prepareSimulation(xml, objetivo, escenarios, modelosDeEscenarios, { locale, called: llamadosRef.current });
      if (control.signal.aborted || enVuelo.current !== control) return;
      const { result: rawResult, logSample, cycleTimes } = await runInWorker(ir, scenario, {
        locale,
        logSampleLimit: LOG_SAMPLE_LIMIT,
        signal: control.signal,
        onProgress: (progreso) => {
          if (!control.signal.aborted && enVuelo.current === control) setSim({ progreso, tipo: 'simulando' });
        },
      });
      if (control.signal.aborted || enVuelo.current !== control || modelRevision !== revisionRef.current) return;
      const result = { ...rawResult, warnings: [...new Set([...warnings, ...rawResult.warnings])] };
      setIr(ir);
      const runId = crypto.randomUUID();
      logs.current.set(runId, { rows: logSample, truncated: logSample.length >= LOG_SAMPLE_LIMIT, ciclos: cycleTimes });
      // Only the last ten runs keep their log: ten thousand rows each is too much to hold for a
      // whole session of runs nobody will animate again (insertion order, so the oldest go first).
      for (const viejo of [...logs.current.keys()].slice(0, -10)) logs.current.delete(viejo);
      // The shape and the revisions of a stored run are the engine's (`storedRun`, #538), so a run an
      // agent saves with `lila run --save` is current here exactly when one of ours would be.
      setRuns((previous) => [...previous, storedRun({
        id: runId, scenarioName: objetivo, result, xml, modelRevision, scenarioRevision,
        scenario: scenario as unknown as Record<string, unknown>,
      })]);
      if (objetivo === escenarioId) setCorrida({ originalIds: ir.source.originalIds, result, scenario });
      // Lote M (design 01, «if it ends well it moves to Results by itself»): a finished run lands in
      // Results, on the map, with the heat map, the bottlenecks, the KPIs and the tokens ready.
      // This replaces #394's «stay in Simulate with the dock open».
      // A comparison side lands where the person is: they may have left Results meanwhile.
      ok = true;
      if (!paraComparar) { setModo('resultados'); setReproduciendo(false); }
      // A duplicate's first run opens compared with the scenario it came from (#581, design 06):
      // Duplicate + the change + Simulate is the whole what-if.
      const origen = origenDuplicado.current.get(objetivo);
      if (!paraComparar && origen !== undefined && origen in escenarios) {
        origenDuplicado.current.delete(objetivo);
        setComparacion((c) => c ?? { ref: origen, otro: objetivo });
      }
      setSim({ tipo: 'inactivo' });
    } catch (e: unknown) {
      // Cancelar no es un error que enseñar: quien canceló ya dejó la UI como quería. Se
      // comprueba la señal y no el nombre de la excepción, porque `parseBpmn` puede fallar por
      // su cuenta después de que se haya cancelado.
      if (control.signal.aborted) return;
      const mensaje = e instanceof Error ? e.message : String(e);
      // A comparison side that fails is the comparison's card («B has problems»), not the active
      // scenario's error: Run on the active one did not fail.
      if (paraComparar) { ok = true; setFallaComparar({ id: objetivo, mensaje }); setSim({ tipo: 'inactivo' }); return; }
      setSim({ mensaje, tipo: 'error' });
      // The table lists the failure in its Warnings tab.
      setPestanaDock('avisos');
    } finally {
      if (enVuelo.current === control) { enVuelo.current = null; ladoEnVuelo.current = null; }
      // QA of #603: a comparison side whose run was cancelled (or went stale) must not leave
      // «Simulating…» on screen forever: it waits on its card for Retry instead of re-running.
      if (paraComparar && (control.signal.aborted || !ok)) {
        for (const k of [...intentosComparar.current]) if (k.startsWith(`${objetivo}@`)) intentosComparar.current.delete(k);
        setPausaComparar(objetivo);
      }
    }
  }

  useEffect(() => {
    if (reparseando || !ejecutarPendiente) return;
    setEjecutarPendiente(false);
    void simular();
    // `simular` is this render's, the one with the settled scenarios.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reparseando, ejecutarPendiente]);

  /**
   * «Simulated when picked» (design 06): a side of the comparison with no current run is run here,
   * one at a time, with its own seed and replications. Each side is tried once per revision of the
   * model and of that scenario, so a scenario that does not run shows its card instead of looping.
   */
  const faltaComparar = comparacion === null ? null
    : [comparacion.ref, comparacion.otro].find((id) => id in escenarios && !latest.some((r) => r.scenarioName === id)) ?? null;
  useEffect(() => {
    if (faltaComparar === null || faltaComparar === pausaComparar || modelador === null || reparseando || sim.tipo === 'simulando') return;
    const intento = `${faltaComparar}@${revision}:${scenarioRevisions[faltaComparar] ?? 0}`;
    if (intentosComparar.current.has(intento)) return;
    intentosComparar.current.add(intento);
    void simular(faltaComparar, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [faltaComparar, pausaComparar, modelador, reparseando, sim.tipo, revision, scenarioRevisions]);

  /**
   * «Compare with…» from Results (or ⌘K). Not comparing yet: the active scenario against `elegido`,
   * and the reference is the one the other descends from (`extends`), or the base scenario, or else
   * the active one. Already comparing («Choose scenario»): `elegido` replaces the other side.
   */
  function compararCon(elegido: string): void {
    setFallaComparar(null);
    setPausaComparar(null);
    intentosComparar.current.clear();
    if (comparacion !== null) {
      if (elegido !== comparacion.ref) setComparacion({ ref: comparacion.ref, otro: elegido });
    } else {
      const actual = escenarioId;
      if (elegido === actual) return;
      const desciende = (hijo: string, padre: string): boolean => {
        for (let p = escenarios[hijo]?.['extends'], n = 0; typeof p === 'string' && n < 20; p = escenarios[p]?.['extends'], n++) if (p === padre) return true;
        return false;
      };
      const ref = desciende(actual, elegido) || (elegido === baseId && !desciende(elegido, actual)) ? elegido : actual;
      setComparacion({ ref, otro: ref === elegido ? actual : elegido });
    }
    if (modo !== 'resultados') elegirModo('resultados');
  }
  /** The entries of «Compare with…»: every scenario not already on screen, «Simulated» or not. */
  const opcionesComparar: OpcionComparar[] = Object.keys(escenarios)
    .filter((id) => (comparacion === null ? id !== escenarioId : id !== comparacion.ref && id !== comparacion.otro))
    .map((id) => ({ id, nombre: etiquetaEscenario(id, escenarios), simulado: latest.some((r) => r.scenarioName === id) }));

  /**
   * The diagram as an image (#451): the SVG in the theme's colours, the PNG (2×), the PDF and the
   * printout on white paper. The web downloads SVG and PNG and hands PDF to the print dialog (where
   * «Save as PDF» lives); the desktop app saves the three through a native dialog, and prints from
   * the same throwaway iframe as the web.
   */
  async function exportarImagen(tipo: 'svg' | 'png' | 'pdf' | 'imprimir'): Promise<void> {
    if (modelador === null) return;
    const nombre = nombreArchivo(projectName);
    const lila = DESKTOP ? window.lila : undefined;
    try {
      const svg = await modelador.exportarSvg({ papel: tipo !== 'svg' });
      if (tipo === 'imprimir' || (tipo === 'pdf' && lila === undefined)) imprimirSvg(svg, nombre);
      else if (tipo === 'png') {
        const png = await aPng(svg);
        if (lila === undefined) descargar(png, `${nombre}.png`);
        else await lila.exportar({ nombre, tipo, datos: new Uint8Array(await png.arrayBuffer()) });
      } else if (lila === undefined) descargar(new Blob([svg], { type: 'image/svg+xml' }), `${nombre}.svg`);
      else await lila.exportar({ nombre, tipo, datos: svg });
    } catch (e) { setIoError(e instanceof Error ? e.message : String(e)); }
  }

  /**
   * The process document (#454), Word or one HTML page: the diagram on paper (the PNG of #451),
   * every element's documentation in flow order, and the active scenario with its last run on
   * this revision — or, without a run, the scenario alone when it resolves.
   */
  async function exportarDocumento(tipo: 'docx' | 'html'): Promise<void> {
    if (modelador === null) return;
    // #522: one export at a time, and none while a tab switch, save or open has the canvas and the
    // process state out of step (or before the render that brings them back in step): either way
    // the document would mix two processes. It holds the same lock until it is written.
    if (ioLock.current || (procesos.length > 1 && procesos[activo]?.slug !== procesoEnLienzo.current)) {
      setIoError(S.app.exportacionOcupada);
      return;
    }
    const soltar = tomarIoLock()!; // Checked just above, in this same synchronous step.
    setIoError(null);
    try {
      confirmarEdicionEnCurso(serviciosDe(modelador)?.directEditing);
      // #498: the document is of the process on the canvas, and its cover says which one.
      const titulo = procesos.length > 1 ? procesos[activo]?.name ?? projectName : projectName;
      const nombre = nombreArchivo(titulo);
      const lila = DESKTOP ? window.lila : undefined;
      const run = corridaActual;
      // The diagram's XML and its picture, both read from the canvas in this same tick.
      const [xml, svg] = await Promise.all([modelador.exportar(), modelador.exportarSvg({ papel: true })]);
      const [{ ir: modelo, subprocesses, lanes, nodeLanes, laneParents, pool, poolName, types }, annotations, textNotes, png] = await Promise.all([
        // #546: the process the run and the scenarios target, the one Run simulates.
        parseBpmn(xml, { scenarios: [run?.inputs.scenario, ...Object.values(escenarios)], called: llamadosRef.current }),
        // A file bpmn-moddle cannot rewrite still gets its document, without the descriptions.
        readAnnotations(xml).catch(() => ({})),
        // #645: the text annotations, listed in the prose too.
        readTextNotes(xml).catch(() => ({})),
        aPng(svg).then(async (blob) => new Uint8Array(await blob.arrayBuffer())),
      ]);
      const escenario = run !== undefined
        ? { scenario: run.inputs.scenario as unknown as ResolvedScenario, result: run.result }
        : await prepareSimulation(xml, escenarioId, escenarios, modelosDeEscenarios, { locale, called: llamadosRef.current }).then(({ scenario }) => ({ scenario }), () => ({}));
      const hoy = new Date();
      const date = [hoy.getFullYear(), hoy.getMonth() + 1, hoy.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
      // #460: the run's charts, rasterised like the diagram; no run, no charts.
      const charts = run === undefined ? [] : await Promise.all(
        graficasDelDocumento({ ir: modelo, scenario: run.inputs.scenario as unknown as ResolvedScenario, result: run.result, log: logs.current.get(run.id) })
          .map(async ({ svg, alt }) => ({ alt, png: new Uint8Array(await (await aPng(svg)).arrayBuffer()) })),
      );
      const doc = buildProcessDocument({ ir: modelo, annotations, textNotes, subprocesses, lanes, nodeLanes, laneParents, pool, poolName, types, title: titulo, date, locale, png, charts, ...escenario });
      if (tipo === 'docx') {
        const datos = toDocx(doc);
        if (lila === undefined) descargar(new Blob([datos.slice()], { type: DOCX_MIME_TYPE }), `${nombre}.docx`);
        else await lila.exportar({ nombre, tipo, datos });
      } else {
        const datos = toHtml(doc);
        if (lila === undefined) descargar(new Blob([datos], { type: 'text/html' }), `${nombre}.html`);
        else await lila.exportar({ nombre, tipo, datos });
      }
    } catch (e) { setIoError(e instanceof Error ? e.message : String(e)); }
    finally { soltar(); }
  }

  async function exportar(): Promise<void> {
    if (modelador === null) return;
    confirmarEdicionEnCurso(serviciosDe(modelador)?.directEditing);
    // Nada se descarga mientras el usuario no vea qué se pierde (LILA-192).
    if (!await aceptaPerdida('exportar')) return;
    try { await store.putProcess(procesoId, await modelador.exportar({ aceptarPerdida: true })); }
    catch (e) { setIoError(e instanceof Error ? e.message : String(e)); }
  }

  // --- Hideable regions (#412) ---
  const visibles = paneles[modo];
  const hayIzquierda = conIzquierda(modo);
  /** The detached scenario window counts as «right panel hidden» while it shows the scenario. */
  const ocultoPorVentana = ventanaEscenario !== null && pestana === 'simulacion' && modo !== 'resultados';
  /** Comparing takes the whole width for the two maps (design 06: no side panel). */
  const comparando = modo === 'resultados' && comparacion !== null;
  const derechaVisible = visibles.derecha && !(ocultoPorVentana && !verConVentana) && !comparando;
  /**
   * #419: a failed Run is drawn in the Simulation tab; when that tab is not the one on screen the
   * error goes to the status bar instead, so Run never fails silently and never shows it twice.
   * Everything that hides the tab belongs in this one condition, the hidden right panel (#412)
   * included.
   */
  const errorSimOculto = sim.tipo === 'error' && modo !== 'resultados' && (pestana !== 'simulacion' || !derechaVisible) ? sim.mensaje : null;
  /**
   * #430: a Run refused only because of orphan scenario entries (a configured shape was deleted)
   * offers to drop them in the status bar; the scenario panel lists them with the same button.
   * Changing the scenarios clears the failed run (`cambiarEscenario` → `cancelarCorrida`).
   */
  const soloHuerfanas = sim.tipo === 'error' && sim.mensaje.split('\n').every((linea) => linea.startsWith('E-ELEMENTO-DESCONOCIDO:'));
  const quitarHuerfanas = soloHuerfanas && ir !== null && Object.keys(sinHuerfanas(escenarios, ir)).length > 0 && (
    <button type="button" className="boton" onClick={() => {
      for (const [otro, escenario] of Object.entries(sinHuerfanas(escenarios, ir))) cambiarEscenario(otro, escenario);
    }}>{S.escenario.quitarHuerfanas}</button>
  );
  // Only in the status bar: with the Simulation tab on screen the scenario panel already offers it.
  const botonHuerfanas = errorSimOculto !== null && quitarHuerfanas;
  // And on the Results error card, where a failed Run lands when it is pressed from Results.
  const botonHuerfanasTarjeta = quitarHuerfanas;
  /**
   * An error the status bar is showing right now. A hidden status bar comes back for it: an
   * error nobody can see is worse than a bar the user asked to hide. Errors only — the loose
   * `.bpmn` notice and the import warnings last as long as the model, and would pin the bar for
   * the whole session (QA of #429).
   */
  const hayAlerta = ioError !== null || perdidasAlExportar.length > 0 || estado.error !== null || avisoTema !== null
    || errorSimOculto !== null || cambioExterno;
  const visible: Record<Region, boolean> = {
    izquierda: hayIzquierda && visibles.izquierda,
    derecha: derechaVisible,
    diagramas: visibles.diagramas,
    estado: visibles.estado || hayAlerta,
    dock: modo === 'resultados' && visibles.dock,
  };
  /**
   * What the toggles show as pressed and flip: what is on screen, except for the status bar, whose
   * toggle keeps showing (and recording) the user's choice while an error forces the bar in.
   */
  const pulsado: Record<Region, boolean> = { ...visible, estado: visibles.estado };
  /** The Warnings tab of the results table: the live lint, then a failed Run. */
  const avisosDock: AvisoDock[] = [
    ...validacion.problemas.map((p) => ({ mensaje: p.mensaje, severidad: p.severidad, codigo: p.codigo, ruta: p.ruta })),
    ...(sim.tipo === 'error' ? [{ mensaje: S.app.errorSimular(sim.mensaje), severidad: 'error' as const }] : []),
  ];
  const tituloRegion = (r: Region): string => (r === 'estado' && hayAlerta ? S.app.tituloEstadoForzado : S.app.tituloRegiones[r]);

  /** Show or hide `region` in the current mode, and save the whole map. `false` = nothing to do. */
  function alternarRegion(region: Region): boolean {
    if (region === 'izquierda' && !hayIzquierda) return false;
    if (region === 'dock' && modo !== 'resultados') return false;
    const mostrar = !pulsado[region];
    // Hiding the region that holds the focus would drop it on `<body>`: it goes to the toggle.
    // The collapsed results table keeps its header, so the focus can stay where it is.
    if (!mostrar && region !== 'dock' && !(region === 'estado' && hayAlerta) && document.getElementById(ID_REGION[region])?.contains(document.activeElement)) enfocarToggle(region);
    // While detached the right toggle only peeks at the docked panel: the saved choice stays.
    if (region === 'derecha' && ocultoPorVentana) {
      setVerConVentana(mostrar);
      if (!mostrar || visibles.derecha) return true;
    }
    fijarRegion(modo, region, mostrar);
    return true;
  }
  /** Write one region of one mode into the map, and save it whole (the bridge merges shallowly). */
  function fijarRegion(m: ModoId, region: Region, mostrar: boolean): void {
    const actual = panelesRef.current;
    if (actual[m][region] === mostrar) return;
    const siguiente = { ...actual, [m]: { ...actual[m], [region]: mostrar } };
    panelesRef.current = siguiente;
    setPaneles(siguiente);
    recordar({ paneles: siguiente });
  }

  // --- Shortcuts (#413): one handler per entry of `atajos.ts` that the app owns ---
  /**
   * «▶ Simulate» of the top bar and ⌘↩ (Lote M, C1): with problems that hold the run back it takes
   * the person to the first one in the Simulate panel instead of running; otherwise it runs.
   */
  /**
   * The badge's count. While the panel is mounted (its tab, or detached) it is the panel's own
   * number, so the two always agree; otherwise (Results, or another tab) the shell's lint: its
   * errors, plus the unsupported elements that Model shows as warnings and every other mode, and
   * Run, treats as errors (#455).
   */
  const panelMontado = ventanaEscenario !== null || modo === 'simular' || (modo !== 'resultados' && pestana === 'simulacion');
  const conteoProblemas = panelMontado
    ? conteoPanel
    : validacion.problemas.filter((p) => p.severidad === 'error').length + problemasModelo.filter((p) => p.severidad === 'warning').length;
  function simularDesdeBarra(): void {
    if (conteoProblemas > 0) {
      elegirModo('simular');
      // The panel has to be on screen to show the problem (a hidden right panel would swallow it).
      fijarRegion('simular', 'derecha', true);
      setIrAlProblema((n) => (n ?? 0) + 1);
      return;
    }
    void simular();
  }

  function elegirModo(m: ModoId): void {
    setModo(m);
    if (m === 'simular') setPestana('simulacion');
    if (m !== 'resultados') setReproduciendo(false);
  }
  /** F2: rename the one selected element in place (bpmn-js has no key for it). */
  function renombrar(): void {
    const s = serviciosDe(modelador);
    const [unico, ...otros] = s?.selection.get() ?? [];
    if (unico !== undefined && otros.length === 0) s!.directEditing.activate(unico);
  }
  /** Shift+F6: to the right panel's first control, or to its toggle while it is hidden (#412). */
  function irPanel(): void {
    const panel = document.getElementById(ID_REGION.derecha);
    const destino = panel?.offsetParent === null ? null
      : panel?.querySelector<HTMLElement>('button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea, [tabindex]:not([tabindex="-1"])');
    if (destino) destino.focus(); else enfocarToggle('derecha');
  }
  // Exhaustive on purpose: a new entry in `ATAJOS` does not compile until it has a handler here.
  const atajos: Record<AtajoPropio, () => void> = {
    nuevo: () => ejecutar('nuevo'),
    abrir: () => ejecutar('abrir'),
    guardar: () => ejecutar('guardar'),
    guardarComo: () => ejecutar('guardarComo'),
    imprimir: () => void exportarImagen('imprimir'),
    ajustes: () => ejecutar('ajustes'),
    paleta: () => abrirPaletaRef.current(desdeHija.current),
    ...Object.fromEntries(MODO_IDS.map((m) => [`modo:${m}`, () => elegirModo(m)])) as Record<`modo:${ModoId}`, () => void>,
    // The Run button is replaced by Cancel while a run is in flight; the key follows the button.
    ejecutar: () => { if (enVuelo.current === null && modelador !== null) simularDesdeBarra(); },
    cancelar: cancelarCorrida,
    // Space (Lote M): the tokens on the Results map; nothing elsewhere (`despachar` lets it through).
    reproducir: () => { if (modo === 'resultados' && !comparando && verTokens && replay !== null) setReproduciendo((r) => !r); },
    zoomMas: () => modelador?.zoom(1.2),
    zoomMenos: () => modelador?.zoom(1 / 1.2),
    ajustarVista: () => modelador?.ajustar(),
    renombrar,
    ...Object.fromEntries(ALINEAR_IDS.map((id) => [id, () => { if (modo === 'modelar') modelador?.alinear?.(ALINEACIONES[id]); }])) as Record<AtajoAlinear, () => void>,
    izquierda: () => alternarRegion('izquierda'),
    derecha: () => alternarRegion('derecha'),
    diagramas: () => alternarRegion('diagramas'),
    estado: () => alternarRegion('estado'),
    dock: () => alternarRegion('dock'),
    irModos: () => document.querySelector<HTMLElement>('.modos .modo')?.focus(),
    irPanel,
  };
  const atajosRef = useRef(atajos);
  atajosRef.current = atajos;

  /**
   * The one keyboard dispatcher (#413), on `window` in the CAPTURE phase: it runs before bpmn-js's
   * canvas listener, so ⌘0 fits the diagram instead of bpmn-js's 100 % and ⌘+/⌘− zoom once, not
   * twice. Rules, in order: the first own entry that matches wins; in Electron the entries of the
   * native menu are left to it (they come back through `onMenu`, and would fire twice on
   * Windows/Linux otherwise); a key without ⌘/Ctrl is typing inside a field; nothing fires while a
   * dialog or the welcome screen is up (they handle their own keys); Esc only cancels a run.
   * Tab is Tab again: #412's Tab-on-the-canvas panel toggle is gone (WCAG 2.1.2).
   */
  const despachar = (e: KeyboardEvent, soloHija = false): void => {
    if (e.isComposing) return;
    // bpmn-js-token-simulation toggles on a T with any modifier and locks the canvas (#492); only
    // «Validate paths» turns it on and off, so a modified T never reaches the canvas, in any mode.
    // This runs before the `ATAJOS` lookup below: Ctrl+T/⌘T/Alt+T and their ⇧ variants match no
    // entry of Lila's own map (QA of #504, M1), so without this line they would fall straight
    // through the `a === undefined` return just below and reach bpmn-js untouched.
    // `e.key`, not `e.code`: the library reads the typed character, so on Dvorak the physical T
    // types «y» and «t» sits on KeyK (QA of #504, second pass).
    if ((e.key === 't' || e.key === 'T') && (e.altKey || e.ctrlKey || e.metaKey)) e.stopPropagation();
    // Lote M: Alt+1…6 open a Simulate step from any mode. The panel handles them itself on its own
    // document: docked in Simulate (where it is always mounted, C6) and in the detached window.
    // Elsewhere — Model, Results, or the main window while the panel is detached (QA of #604) —
    // the shell switches to Simulate and asks the panel for the step, wherever it is.
    const pasoEnPantalla = soloHija || (ventanaEscenario === null && modo === 'simular');
    const paso = pasoEnPantalla ? undefined : ATAJOS.find((x) => 'panel' in x && coincide(x, e, MAC));
    if (paso !== undefined && !bloqueado() && !(e.target as Element | null)?.closest?.(CAMPO)) {
      e.preventDefault();
      e.stopPropagation();
      elegirModo('simular');
      const pedido = paso.id.slice('paso:'.length) as PasoId;
      setPasoPedido(pedido);
      // C6 (QA of #605): the focus lands on that step's tab in the sub-bar, like Alt+n docked — once
      // the bar is drawn and the step selected (the slot mounts a render or two after the mode).
      let intentos = 0;
      const luego = (f: () => void): void => { if (typeof requestAnimationFrame === 'function') requestAnimationFrame(f); else setTimeout(f, 16); };
      const enfocar = (): void => {
        const tab = document.getElementById(`sim-paso-${pedido}`);
        if (tab?.getAttribute('aria-selected') === 'true') { tab.focus(); return; }
        if ((intentos += 1) < 20) luego(enfocar);
      };
      luego(enfocar);
      return;
    }
    const a = ATAJOS.find((x) => !('lienzo' in x) && (!soloHija || 'hija' in x) && coincide(x, e, MAC));
    if (a === undefined || (DESKTOP && 'menu' in a) || bloqueado()) return;
    // On the web Ctrl+1…6 (and ⌘1…⌘6 in Firefox) switch browser tabs: the modes are the tabs'
    // and ⌘K's there, the keys belong to the desktop app only.
    if (!DESKTOP && a.grupo === 'modos') return;
    const conMod = a.tecla.startsWith('Mod+');
    if (!conMod && (e.target as Element | null)?.closest?.(CAMPO)) return;
    if ('ambito' in a && (enVuelo.current === null || menuAbierto())) return;
    // Space is the tokens' key in Results only, and a focused control's own key everywhere: a
    // button, a tab, a summary or a link presses on Space, so it is left to it (design 05).
    if (a.id === 'reproducir' && (modo !== 'resultados' || comparando || replay === null || !verTokens
      || (e.target as Element | null)?.closest?.('button, summary, a, [role="tab"], [role="slider"], input, select, textarea, [contenteditable]'))) return;
    // Comparing hides the canvas behind the maps: its keys go back to the browser (page zoom, WCAG 1.4.4).
    if (a.grupo === 'lienzo' && comparando) return;
    // Aligning is a Model action (#453): elsewhere ⌥⇧ + letter stays out of the app's own
    // handling, but it must still be kept from bpmn-js-token-simulation's canvas listener (#492:
    // Alt+Shift+T toggled the token simulation in Simulate/Validate paths) — same hiding as below.
    // ⌘J / Ctrl+J only acts in Results (the results table); elsewhere it stays the browser's (Downloads).
    if (a.id === 'dock' && (modo !== 'resultados' || comparando)) return;
    if (a.id in ALINEACIONES && modo !== 'modelar') {
      if (conMod || e.altKey) e.stopPropagation();
      return;
    }
    e.preventDefault();
    // Only the ⌘ and ⌥ keys are hidden from the target (bpmn-js zooms on ⌘ ones, and the token
    // simulation toggles on a T with any modifier, locking the canvas: #453); Esc, F2 and F6 still
    // reach whatever else listens.
    if (conMod || e.altKey) e.stopPropagation();
    // A held key is swallowed, not repeated (QA of #436, M1): one save / run / toggle per press,
    // and the browser never gets the repeats (⌘S «Save page as», ⇧⌘B bookmarks bar). Zoom repeats.
    if (e.repeat && a.id !== 'zoomMas' && a.id !== 'zoomMenos') return;
    atajosRef.current[a.id as AtajoPropio]();
  };
  /**
   * The detached scenario window (design 2c) forwards only the `hija` entries (QA of #391): Open
   * would click the file input of the MAIN document with the popup's user activation, the browser
   * refuses the chooser without ever settling it and the app stays busy until reload; Settings
   * would open modal behind the window the user is looking at.
   */
  const teclasHija = (e: KeyboardEvent): void => {
    desdeHija.current = true;
    try { despachar(e, true); } finally { desdeHija.current = false; }
  };
  const despacharRef = useRef(despachar);
  despacharRef.current = despachar;
  useEffect(() => {
    const oyente = (e: KeyboardEvent): void => despacharRef.current(e);
    window.addEventListener('keydown', oyente, true);
    return () => window.removeEventListener('keydown', oyente, true);
  }, []);

  /** The compact palette keeps its own `localStorage` key, as before #406 (web and desktop). */
  function guardarCompacta(activa: boolean): void {
    try { localStorage.setItem(storageKey('paleta'), activa ? 'compacta' : 'normal'); } catch { /* private mode: nothing persists, nothing breaks */ }
  }
  function cambiarCompacta(): void {
    guardarCompacta(!compacta);
    setCompacta(!compacta);
  }

  /**
   * The full Results view (its four sections, charts and CSV/XLSX), written once: the «Full
   * results» tab of the results table, or the detached Results window (#395) with the summary.
   */
  const vistaResultados = corrida !== null && ir !== null
    ? <ResultsView ir={ir} scenario={corrida.scenario} result={corrida.result}
        log={corridaActual === undefined ? undefined : logs.current.get(corridaActual.id)} />
    : <p>{S.app.sinResultados} {runs.length > 0 && S.app.sinCorridaActual}</p>;

  const nombreActivo = etiquetaEscenario(escenarioId, escenarios);
  const tarjetaResultados = sim.tipo === 'simulando' ? null
    : sim.tipo === 'error' ? (
      <Tarjeta tono="error" kicker={S.c5.resultados.errorKicker} titulo={S.c5.resultados.errorTitulo(Math.max(1, validacion.errores))} texto={sim.mensaje.split('\n')[0]}>
        {validacion.primero !== null && (
          <button type="button" className="boton" onClick={() => { const id = validacion.primero!; elegirModo('simular'); modelador?.seleccionar?.(id); }}>{S.c5.resultados.irAlPrimero}</button>
        )}
        {botonHuerfanasTarjeta}
        <button type="button" className="boton primario" disabled={modelador === null} onClick={() => void simular()}>{S.c5.resultados.reintentar}</button>
      </Tarjeta>
    ) : corrida === null ? (
      <Tarjeta tono="acento" lila kicker={S.c5.resultados.vacioKicker} titulo={S.c5.resultados.vacioTitulo(nombreActivo)} texto={S.c5.resultados.vacioTexto}>
        <button type="button" className="boton primario" disabled={modelador === null} onClick={() => void simular()}>{S.c5.resultados.simularAhora}</button>
      </Tarjeta>
    ) : null;

  /** Compare (design 06): cards while a side is missing, the comparison once both have a run. */
  const vistaComparar = ((): React.ReactNode => {
    if (comparacion === null) return null;
    const runDe = (id: string): StoredRun | undefined => latest.find((r) => r.scenarioName === id);
    const nombreRef = etiquetaEscenario(comparacion.ref, escenarios);
    const nombreOtro = etiquetaEscenario(comparacion.otro, escenarios);
    const cerrar = (
      <button type="button" className="boton" onClick={() => setComparacion(null)}>{`${S.c5.comparar.cerrar} ✕`}</button>
    );
    if (!(comparacion.ref in escenarios) || !(comparacion.otro in escenarios)) {
      return (
        <Tarjeta tono="acento" kicker={S.c5.comparar.vacioKicker} titulo={S.c5.comparar.vacioTitulo} texto={S.c5.comparar.vacioTexto}>
          <button type="button" className="boton primario" onClick={() => { setComparacion(null); duplicarActivo(); }}>{S.c5.comparar.duplicarComo(nombreActivo)}</button>
          {cerrar}
        </Tarjeta>
      );
    }
    if (fallaComparar !== null) {
      const nombre = etiquetaEscenario(fallaComparar.id, escenarios);
      return (
        <Tarjeta tono="error" kicker={S.c5.comparar.errorKicker} titulo={S.c5.comparar.errorTitulo(nombre)} texto={fallaComparar.mensaje.split('\n')[0]}>
          <button type="button" className="boton primario" onClick={() => { const id = fallaComparar.id; setComparacion(null); setFallaComparar(null); elegirEscenario(id); elegirModo('simular'); }}>{S.c5.comparar.corregir}</button>
          <MenuComparar opciones={opcionesComparar} onElegir={compararCon} etiqueta={S.c5.comparar.elegirOtro} />
          {cerrar}
        </Tarjeta>
      );
    }
    const a = runDe(comparacion.ref);
    const b = runDe(comparacion.otro);
    if (a === undefined || b === undefined || ir === null) {
      const faltaId = a === undefined ? comparacion.ref : comparacion.otro;
      const falta = etiquetaEscenario(faltaId, escenarios);
      // Cancelled (QA of #603): the card says so and offers Retry, instead of «Simulating…» forever.
      if (pausaComparar === faltaId && sim.tipo !== 'simulando') {
        return (
          <Tarjeta tono="acento" kicker={S.c5.comparar.canceladaKicker} titulo={S.c5.comparar.cancelada(falta)} texto={S.c5.comparar.canceladaTexto}>
            <button type="button" className="boton primario" onClick={() => setPausaComparar(null)}>{S.c5.resultados.reintentar}</button>
            {cerrar}
          </Tarjeta>
        );
      }
      return (
        <Tarjeta tono="acento" kicker={S.c5.comparar.simulandoKicker} titulo={S.c5.comparar.simulando(falta)} texto={S.c5.comparar.simulandoTexto}>
          {sim.tipo === 'simulando' && sim.progreso !== null && (
            <div className="progreso-pista c5-progreso"><div style={{ width: `${Math.round(sim.progreso.fraction * 100)}%` }} /></div>
          )}
          {sim.tipo === 'simulando' && <button type="button" className="boton" onClick={cancelarCorrida}>{S.app.cancelar}</button>}
          {cerrar}
        </Tarjeta>
      );
    }
    const lado = (r: StoredRun): { result: StoredRun['result']; scenario: ResolvedScenario; originalIds: Readonly<Record<string, string>> } =>
      ({ result: r.result, scenario: r.inputs.scenario as unknown as ResolvedScenario, originalIds: ir.source.originalIds });
    // The full comparison of before (CompareView): the reference first, then the other side, then
    // every other scenario with a current run (its chips hide them), as the Compare mode did.
    const todos = [a, b, ...latest.filter((r) => r !== a && r !== b)];
    return (
      <VistaComparar
        referencia={lado(a)}
        otro={lado(b)}
        nombreRef={nombreRef}
        nombreOtro={nombreOtro}
        metas={[a, b].map((r) => runMetaFrom(etiquetaEscenario(r.scenarioName, escenarios), r.inputs.scenario as unknown as ResolvedScenario, r.result))}
        mapas={{ xml: b.inputs.xml ?? null, tareas: tareasIr, tema: `${temaId}|${tema?.tokens?.['diagram.fill'] ?? ''}` }}
        opciones={opcionesComparar}
        onElegir={compararCon}
        onIntercambiar={() => setComparacion({ ref: comparacion.otro, otro: comparacion.ref })}
        onCerrar={() => setComparacion(null)}
        detalle={<DetalleComparar ir={ir} runs={todos} escenarios={escenarios} locale={locale} />}
      />
    );
  })();
  /**
   * The scenario panel, written once: it is drawn docked in the aside or inside the detached window
   * (design 2c), never both. ponytail: moving it between the two remounts it, so the step it was
   * on goes back to the first one (an «Edit in …» ask is consumed once, #396); lift `paso` to the
   * shell if anybody minds.
   */
  const panelEscenario = (
    <ScenarioPanel
      enVentana={ventanaEscenario !== null}
      archivo={escenarioId}
      escenarios={escenarios}
      onCambio={cambiarEscenario}
      onGuardar={() => { void guardar(); }}
      onDuplicar={(copia, escenario) => { origenDuplicado.current.set(copia, escenarioId); anadirEscenario(copia, escenario); }}
      ir={ir}
      otrosProcesos={otrosProcesos}
      problemasExtra={problemasModelo}
      nombresExtra={nombresModelo}
      seleccion={seleccion}
      avanzado={avanzado}
      pasoPedido={pasoPedido}
      onPasoAtendido={() => { setPasoPedido(null); }}
      onSimular={() => { void simular(); }}
      onConteoProblemas={setConteoPanel}
      irAlProblema={irAlProblema}
      onProblemaAtendido={() => { setIrAlProblema(null); }}
      onPasoVisible={setPasoVisible}
      barraPasos={modo === 'simular' ? ranuraPasos : null}
      pasoInicial={pasoVisible}
      cuerpoOculto={ventanaEscenario === null && pestana !== 'simulacion'}
      onElegirPaso={() => { if (modo === 'simular') setPestana('simulacion'); }}
      onSeleccionar={(id) => { setSeleccion(id); if (id !== null) modelador?.seleccionar?.(id); else modelador?.servicios.selection.select([]); }}
    />
  );

  /** Light or dark native controls (design 2d); the detached window copies it like the theme. */
  const esquema = temaClaro(tema) ? 'claro' : 'oscuro';
  const rotuloArchivo = procesos.length > 1 ? procesos[activo]?.name ?? archivo : archivo;

  return (
    <div
      className={['app', ...(hayIzquierda && !visible.izquierda ? ['sin-izquierda'] : []), ...(visible.derecha ? [] : ['sin-panel']),
        ...(visible.diagramas ? [] : ['sin-diagramas']), ...(visible.estado ? [] : ['sin-estado']),
        ...(modo === 'resultados' && !visible.dock ? ['sin-dock'] : []), `modo-${modo}`, ...(comparando ? ['comparando'] : [])].join(' ')}
      data-densidad={densidad}
      data-theme={decoratedTheme}
      data-esquema={esquema}
      style={{ '--panel-ancho': `${panelAncho}px`, '--paleta-ancho': `${paletaAncho}px`, '--dock-alto': `${altoDock}px` } as React.CSSProperties}
    >
      {pendingAction !== null && <dialog ref={replaceDialog} className="confirmar-reemplazo" aria-labelledby="reemplazo-titulo" onCancel={(event) => { event.preventDefault(); if (!ioBusy) setPendingAction(null); }}>
        <h2 id="reemplazo-titulo">{S.app.reemplazoTitulo}</h2>
        <p>{S.app.reemplazoTexto(projectName)}</p>
        {ioError && <p role="alert">{ioError}</p>}
        <div className="acciones">
          <button className="boton primario" disabled={ioBusy} onClick={() => void (async () => {
            const next = pendingAction;
            if (await guardar()) { setPendingAction(null); await projectAction(next, true); }
          })()}>{S.app.guardarYContinuar}</button>
          <button className="boton" disabled={ioBusy} onClick={() => { const next = pendingAction; setPendingAction(null); void projectAction(next, true); }}>{S.app.descartar}</button>
          <button className="boton" disabled={ioBusy} onClick={() => setPendingAction(null)}>{S.app.cancelar}</button>
        </div>
      </dialog>}
      {/* #472: shown once, the first time the theme follows the system on its own. Esc = Keep.
          It opens unasked, so every answer `close()`s it before unmounting: that is what makes the
          browser give the focus back to whatever had it. */}
      {avisoSistema !== null && <dialog ref={avisoDialog} className="aviso-sistema" aria-labelledby="aviso-sistema-titulo" aria-describedby="aviso-sistema-texto" onCancel={(event) => { event.preventDefault(); avisoDialog.current?.close(); setAvisoSistema(null); }}>
        <h2 id="aviso-sistema-titulo">{S.apariencia.avisoTitulo}</h2>
        <p id="aviso-sistema-texto">{S.apariencia.avisoTexto(temaDe(temaId, temas)?.tema.name ?? S.app.temas[temaId as TemaId] ?? temaId, avisoSistema.oscuro)}</p>
        <div className="acciones">
          <button className="boton primario" type="button" onClick={() => { avisoDialog.current?.close(); setAvisoSistema(null); }}>{S.apariencia.mantener}</button>
          <button className="boton" type="button" onClick={() => { const { anterior } = avisoSistema; avisoDialog.current?.close(); setAvisoSistema(null); cambiarSeguir(false, anterior); }}>{S.apariencia.apagar}</button>
        </div>
      </dialog>}
      {confirmarPerdida !== null && <dialog ref={exportDialog} className="confirmar-perdida" aria-labelledby="perdida-titulo" onCancel={(event) => { event.preventDefault(); responderPerdida(false); }}>
        <h2 id="perdida-titulo">{S.app.perdidaTitulo(perdidasAlExportar.length)}</h2>
        <p>{S.app.perdidaTexto(confirmarPerdida === 'guardar')}</p>
        <ul>{perdidasAlExportar.map((perdida) => <li key={perdida}>{perdida}</li>)}</ul>
        <div className="acciones">
          <button className="boton primario" type="button" onClick={() => responderPerdida(true)}>{S.app.perdidaConfirmar(S.app.perdidaVerbo[confirmarPerdida])}</button>
          <button className="boton" type="button" onClick={() => responderPerdida(false)}>{S.app.cancelar}</button>
        </div>
      </dialog>}
      {bienvenida && <Bienvenida
        recientes={recientes}
        temaNombre={tema?.name ?? S.app.temas[temaId as TemaId] ?? temaId}
        densidadTexto={S.app.densidadEstado(S.app.densidadNombre(densidad))}
        // #458, QA of #505 (S2): every action from the welcome screen — including an example —
        // goes through `projectAction`, so it gets the same dirty confirmation, `ioLock` and
        // `respuestaPerdida` guard as «New»/«Open»/a recent project.
        onAccion={(accion) => void projectAction(accion)}
        onAjustes={() => ejecutar('ajustes')}
      />}
      <header className="barra">
        <div className="identidad">
          <img className="logo" src={`${import.meta.env.BASE_URL}branding/lila-transparent.png`} alt="" aria-hidden="true" width="26" height="26" />
          {/* En Electron el nombre del producto ya va en la barra de título del sistema
              (diseño 2d): repetirlo aquí encima del icono sería ruido. */}
          {!DESKTOP && <span className="producto">{S.app.marca}</span>}
          <span className="separador" aria-hidden="true" />
          <div>
            <div className="proyecto">{projectName}</div>
            {/* Several processes share the file name `model.bpmn`: the bar names the process on the canvas (#537). */}
            <div className={dirty ? 'archivo sucio' : 'archivo'} title={`${rotuloArchivo} · ${dirty ? S.app.sinGuardar : S.app.guardado}`}>
              {rotuloArchivo}<span className="archivo-estado"> · {dirty ? S.app.sinGuardar : S.app.guardado}</span>
            </div>
          </div>
        </div>
        <nav className="modos">
          {MODO_IDS.map((m) => (
            <button
              key={m}
              type="button"
              className={m === modo ? 'modo activo' : 'modo'}
              aria-current={m === modo ? 'page' : undefined}
              title={DESKTOP ? `${S.app.modos[m]}${atajo(`modo:${m}`)}` : undefined}
              onClick={() => elegirModo(m)}
            >
              {S.app.modos[m]}
              {/* Results has a run to show (design 05): a dot, named for screen readers by the title. */}
              {m === 'resultados' && corridaActual !== undefined && <span className="c5-punto" title={S.c5.escenario.simulado} />}
            </button>
          ))}
        </nav>
        {/* In desktop (#411) these same actions also live here, with the same wording as the
            native menu (`apps/desktop/src/menu.ts`, which stays with its accelerators): the owner
            wasn't finding them there alone. The `<details>` is the same element in both modes —no
            library, no React state, keyboard support for free— only its entries change. `Esc`
            closes it by hand —`<details>` doesn't ship that, it's a `<dialog>`/popover feature—
            with the usual `onKeyDown`, which also returns focus to the summary (QA of #432, N2):
            otherwise it lands on an item hidden inside the now-closed `<details>`. A click outside
            closes it via `alternarMenu`'s `pointerdown` on `document` (there was none
            before). */}
        <details className="menu-archivo" onToggle={alternarMenu} onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          const d = e.currentTarget;
          d.open = false;
          d.querySelector<HTMLElement>(':scope > summary')?.focus();
        }}>
          <summary>{S.app.menuArchivo}</summary>
          <div onClick={(e) => {
            // #411: a click on the "Open recent" `<summary>` should only open/close THAT submenu
            // (its own native `<details>` already does that); without this `return`, the click
            // also bubbles up here and closes the whole dropdown before the user gets to see the
            // recents list.
            if ((e.target as HTMLElement).closest('summary') !== null) return;
            (e.currentTarget.parentElement as HTMLDetailsElement).open = false;
          }}>
            {DESKTOP ? <>
              <button type="button" title={`${S.app.menuEscritorio.nuevoProyecto}${atajo('nuevo')}`} disabled={ioBusy || modelador === null} onClick={() => void projectAction('new')}>{S.app.menuEscritorio.nuevoProyecto}</button>
              <button type="button" title={`${S.app.menuEscritorio.abrirProyecto}${atajo('abrir')}`} disabled={ioBusy || modelador === null} onClick={() => void projectAction('open')}>{S.app.menuEscritorio.abrirProyecto}</button>
              <button type="button" disabled={ioBusy || modelador === null} onClick={() => void projectAction('openFile')}>{S.app.menuEscritorio.abrirProyectoArchivo}</button>
              <button type="button" disabled={ioBusy || modelador === null} onClick={() => void projectAction('bpmn')}>{S.app.menuEscritorio.importarBpmn}</button>
              <details className="menu-archivo-reciente">
                <summary>{S.app.menuEscritorio.abrirReciente}</summary>
                <div>
                  {recientesMenu.length === 0
                    ? <button type="button" disabled>{S.app.menuEscritorio.ninguno}</button>
                    : recientesMenu.map((r) => (
                      <button key={r.dir} type="button" title={r.dir} disabled={ioBusy || modelador === null} onClick={() => ejecutar({ openRecent: r.dir })}>
                        {r.name} <small className="mono">{r.dir}</small>
                      </button>
                    ))}
                </div>
              </details>
              <hr />
              <button type="button" title={`${S.app.menuEscritorio.guardarProyecto}${atajo('guardar')}`} disabled={ioBusy || modelador === null} onClick={() => void guardar()}>{S.app.menuEscritorio.guardarProyecto}</button>
              <button type="button" title={`${S.app.menuEscritorio.guardarComo}${atajo('guardarComo')}`} disabled={ioBusy || modelador === null} onClick={() => void guardar(true)}>{S.app.menuEscritorio.guardarComo}</button>
              <button type="button" disabled={ioBusy || modelador === null} onClick={() => void guardar(true, true)}>{S.app.menuEscritorio.guardarComoCarpeta}</button>
              <hr />
              <button type="button" disabled={modelador === null} onClick={() => ejecutar('exportarSvg')}>{S.app.menuEscritorio.exportarSvg}</button>
              <button type="button" disabled={modelador === null} onClick={() => ejecutar('exportarPng')}>{S.app.menuEscritorio.exportarPng}</button>
              <button type="button" disabled={modelador === null} onClick={() => ejecutar('exportarPdf')}>{S.app.menuEscritorio.exportarPdf}</button>
              <button type="button" disabled={modelador === null} onClick={() => ejecutar('exportarDocx')}>{S.app.menuEscritorio.exportarDocx}</button>
              <button type="button" disabled={modelador === null} onClick={() => ejecutar('exportarHtml')}>{S.app.menuEscritorio.exportarHtml}</button>
              <button type="button" title={`${S.app.menuEscritorio.imprimir}${atajo('imprimir')}`} disabled={modelador === null} onClick={() => atajos.imprimir()}>{S.app.menuEscritorio.imprimir}</button>
              <hr />
              <button type="button" onClick={() => ejecutar('acerca')}>{S.app.acercaDe}</button>
              <button type="button" onClick={() => ejecutar('reportarProblema')}>{S.app.reportarProblema}</button>
            </> : <>
              <button type="button" title={`${S.app.tituloNuevo}${atajo('nuevo')}`} disabled={ioBusy || modelador === null} onClick={() => void projectAction('new')}>{S.app.nuevo}</button>
              <button type="button" title={`${S.app.tituloAbrir}${atajo('abrir')}`} disabled={ioBusy || modelador === null} onClick={() => void projectAction('open')}>{S.app.abrir}</button>
              <button type="button" title={`${S.app.tituloGuardar}${atajo('guardar')}`} disabled={ioBusy || modelador === null} onClick={() => void guardar()}>{S.app.guardar}</button>
              <button type="button" title={`${S.app.tituloGuardarComo}${atajo('guardarComo')}`} disabled={ioBusy || modelador === null} onClick={() => void guardar(true)}>{S.app.guardarComo}</button>
              {bpmnFilesEnabled && <>
                <button type="button" disabled={ioBusy || modelador === null} onClick={() => void projectAction('bpmn')}>{S.app.importarBpmn}</button>
                <button type="button" onClick={() => void exportar()}>{S.app.exportarBpmn}</button>
              </>}
              <button type="button" disabled={modelador === null} onClick={() => ejecutar('exportarSvg')}>{S.app.exportarSvg}</button>
              <button type="button" disabled={modelador === null} onClick={() => ejecutar('exportarPng')}>{S.app.exportarPng}</button>
              <button type="button" disabled={modelador === null} onClick={() => ejecutar('exportarDocx')}>{S.app.exportarDocx}</button>
              <button type="button" disabled={modelador === null} onClick={() => ejecutar('exportarHtml')}>{S.app.exportarHtml}</button>
              <button type="button" title={`${S.app.imprimirPdf}${atajo('imprimir')}`} disabled={modelador === null} onClick={() => atajos.imprimir()}>{S.app.imprimirPdf}</button>
              <button type="button" onClick={() => ejecutar('acerca')}>{S.app.acercaDe}</button>
              <button type="button" onClick={() => ejecutar('reportarProblema')}>{S.app.reportarProblema}</button>
            </>}
          </div>
        </details>
        {/* The search box is a button that opens the command palette (#410); the artboard fixes
            its place and width. Its zone is the bar's spring: when fewer than 120 px are left the
            box wraps to a second, clipped line instead of shrinking to an empty box (#423). */}
        <div className="zona-buscador">
          <div className="buscador">
            <button type="button" className="buscador-boton" aria-haspopup="dialog" aria-keyshortcuts={MAC ? 'Meta+K' : 'Control+K'}
              aria-label={S.app.buscar} title={`${S.app.buscar}${atajo('paleta')}`} onClick={() => abrirPaleta()}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.6-3.6" /></svg>
              <span className="pista">{S.app.buscarPista}</span>
              <kbd>{etiqueta(atajoPorId('paleta'), MAC)}</kbd>
            </button>
          </div>
        </div>
        <div className="iconos">
          <button type="button" className="boton icono" aria-label={S.app.deshacer} title={S.app.deshacer} disabled={ioBusy || !modelador?.deshacer} onClick={() => modelador?.deshacer?.()}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 7v6h6" /><path d="M21 17a9 9 0 0 0-15.5-6.4L3 13" /></svg>
          </button>
          <button type="button" className="boton icono" aria-label={S.app.rehacer} title={S.app.rehacer} disabled={ioBusy || !modelador?.rehacer} onClick={() => modelador?.rehacer?.()}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M21 7v6h-6" /><path d="M3 17a9 9 0 0 1 15.5-6.4L21 13" /></svg>
          </button>
        </div>
        {(pestana === 'simulacion' || ventanaEscenario !== null) && (
          <button ref={toggleEscenario} type="button" className="boton icono desacoplar" aria-pressed={ventanaEscenario !== null}
            aria-label={ventanaEscenario === null ? S.app.escenarioAcoplado : S.app.escenarioDesacoplado}
            title={ventanaEscenario === null ? S.app.escenarioAcoplado : S.app.escenarioDesacoplado}
            onClick={() => { if (ventanaEscenario === null) desacoplar(); else acoplar(); }}>
            {/* Icon-only at every width (#405): the label lives in `aria-label`/`title`. */}
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M14 4h6v6M20 4l-8 8M18 14v6H4V6h6" /></svg>
          </button>
        )}
        {(modo === 'resultados' || ventanaResultados !== null) && (
          <button ref={toggleResultados} type="button" className="boton icono desacoplar" aria-pressed={ventanaResultados !== null}
            aria-label={ventanaResultados === null ? S.app.resultadosAcoplados : S.app.resultadosDesacoplados}
            title={ventanaResultados === null ? S.app.resultadosAcoplados : S.app.resultadosDesacoplados}
            onClick={() => { if (ventanaResultados === null) desacoplarResultados(); else acoplarResultados(); }}>
            {/* Bars + the same ↗: it sits next to the scenario toggle, which keeps the plain one. */}
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 21h18M6 17v-5M11 17V9M16 17v-3M15 3h6v6M21 3l-6 6" /></svg>
          </button>
        )}
        {/* Única acción primaria de la app (artboard 01), y el mismo hueco enseña el progreso y
            el botón de cancelar mientras corre (artboard 03). Corre desde cualquier modo.
            #554: Run and Cancel are one keyed button, so the focus a keyboard Run put there stays. 
            Holding Enter repeats the keydown, and each repeat would click the button it has become
            (Run → Cancel → Run…), so the repeats are dropped (`sinAutorepeticion`). */}
        {sim.tipo === 'simulando' ? (
          <>
            <div key="progreso" className="progreso">
              <div className="progreso-cifras">
                <span>{sim.progreso === null ? S.app.preparando : S.app.replicacion(sim.progreso.replication + 1, sim.progreso.totalReplications)}</span>
                {sim.progreso !== null && <span className="por-ciento">{S.app.porCiento(Math.round(sim.progreso.fraction * 100))}</span>}
              </div>
              <div className="progreso-pista"><div style={{ width: `${Math.round((sim.progreso?.fraction ?? 0) * 100)}%` }} /></div>
            </div>
            <button key="accion" type="button" className="boton cancelar" title={`${S.app.cancelar}${atajo('cancelar')}`} onKeyDown={sinAutorepeticion} onClick={cancelarCorrida}>{S.app.cancelar}</button>
          </>
        ) : (<>
          <button key="accion" type="button" className="boton primario ejecutar" title={`${S.app.ejecutar}${atajo('ejecutar')}`} disabled={modelador === null} onKeyDown={sinAutorepeticion} onClick={simularDesdeBarra}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4l14 8-14 8z" /></svg>
            {S.app.ejecutar}
            {/* Design 01: the number of problems that hold the run back, on the button itself. */}
            {conteoProblemas > 0 && <span className="c5-insignia" title={S.c5.problemasPendientes(conteoProblemas)}>{conteoProblemas}</span>}
          </button>
        </>)}
        <button type="button" className="boton icono" title={`${S.app.ajustes}${atajo('ajustes')}`} aria-label={S.app.ajustes} onClick={() => ejecutar('ajustes')}>⚙</button>
        {/* Panel toggles (#412): four icon buttons in wide windows, one «View» menu in narrow
            ones (`app.css` swaps them). Pressed = the region is on screen (see `pulsado`). */}
        <div className="iconos vista-grupo" role="group" aria-label={S.app.vista}>
          {REGIONES.map((r) => (
            <button key={r} type="button" className="boton icono" data-region={r} aria-pressed={pulsado[r]}
              aria-controls={r === 'izquierda' && !hayIzquierda ? undefined : ID_REGION[r]}
              aria-label={S.app.regiones[r]} title={`${tituloRegion(r)}${atajo(r)}`}
              disabled={r === 'izquierda' && !hayIzquierda} onClick={() => alternarRegion(r)}>
              <IconoRegion region={r} />
            </button>
          ))}
        </div>
        {/* Plain toggle buttons like the File menu (QA of #429): no `role="menu"`, which would
            promise arrow-key navigation. Escape closes it and gives the focus back to its button. */}
        <details className="menu-vista" onToggle={alternarMenu} onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          const menu = e.currentTarget as HTMLDetailsElement;
          menu.open = false;
          menu.querySelector('summary')?.focus();
        }}>
          <summary className="boton icono" aria-label={S.app.vista} title={S.app.vista}><IconoRegion region={null} /></summary>
          <div>
            {/* The results table has no top-bar button; in Results it is listed here (QA of #394). */}
            {[...REGIONES, ...(modo === 'resultados' && !comparando ? ['dock' as const] : [])].map((r) => (
              <button key={r} type="button" data-region={r} aria-pressed={pulsado[r]} title={`${tituloRegion(r)}${atajo(r)}`}
                disabled={r === 'izquierda' && !hayIzquierda}
                onClick={(e) => {
                  const menu = e.currentTarget.closest('details')!;
                  menu.open = false;
                  menu.querySelector('summary')?.focus();
                  alternarRegion(r);
                }}>
                <span className="marca-menu" aria-hidden="true">{pulsado[r] ? '✓' : ''}</span>{S.app.regiones[r]}
              </button>
            ))}
            {/* #653: the read-only viewer, for a tablet (phones open it on their own). */}
            {!DESKTOP && <button type="button" onClick={() => location.assign('?visor')}><span className="marca-menu" aria-hidden="true" />{S.visor.modo}</button>}
          </div>
        </details>
      </header>

      <dialog ref={ajustesDialog} className="ajustes" aria-labelledby="ajustes-titulo">
        <AjustesDialogo
          idioma={idioma}
          cambiarIdioma={cambiarIdioma}
          LOCALES={LOCALES}
          temaId={temaId}
          tema={tema ?? null}
          temas={temas}
          densidad={densidad}
          onDensidad={(d) => setDensidad(d as Densidad)}
          avanzado={avanzado}
          onAvanzado={cambiarAvanzado}
          onTemas={guardarTemas}
          onSeleccionar={(id) => void seleccionarTema(id)}
          seguir={seguir}
          onSeguir={(on) => cambiarSeguir(on)}
          ranuras={ranuras}
          onRanura={(esquema, id) => cambiarRanura(esquema, id)}
          abrirAcerca={abrirAcerca}
          cerrarDialogo={() => ajustesDialog.current?.close()}
        />
      </dialog>

      {paletaAbierta && <PaletaComandos comandos={comandosPaleta()} mostrarIds={avanzado} onCerrar={() => setPaletaAbierta(false)} />}

      {ventanaAcerca !== null && (
        <VentanaFlotante
          ventana={ventanaAcerca}
          titulo={S.app.acercaDe}
          tema={decoratedTheme}
          esquema={esquema}
          densidad={densidad}
          cabecera={false}
          onAcoplar={cerrarAcerca}
          onTecla={(e) => { if (e.key === 'Escape') cerrarAcerca(); }}
        >
          <About onCerrar={cerrarAcerca} onKaraoke={() => { cerrarAcerca(); setKaraoke(true); }} />
        </VentanaFlotante>
      )}
      {karaoke && <Karaoke onTerminar={() => setKaraoke(false)} />}

      {ventanaEscenario !== null && (
        <VentanaFlotante
          ventana={ventanaEscenario}
          titulo={S.app.tituloVentanaEscenario(etiquetaEscenario(escenarioId, escenarios))}
          tema={decoratedTheme}
          esquema={esquema}
          densidad={densidad}
          inert={ioBusy}
          onAcoplar={acoplar}
          onGeometria={recordarGeometria}
          onTecla={teclasHija}
        >
          {panelEscenario}
        </VentanaFlotante>
      )}
      {ventanaResultados !== null && (
        <VentanaFlotante
          ventana={ventanaResultados}
          titulo={S.app.tituloVentanaResultados}
          tema={decoratedTheme}
          esquema={esquema}
          densidad={densidad}
          inert={ioBusy}
          onAcoplar={acoplarResultados}
          onGeometria={(g) => recordarGeometria(g, 'ventanaResultados')}
          onTecla={teclasHija}
        >
          <div className="zona-resultados">{vistaResultados}</div>
        </VentanaFlotante>
      )}

      {/* Paleta propia (LILA-207): un raíl a la izquierda del lienzo, no los iconos que bpmn-js
          pinta dentro del contenedor (escondidos en `app.css`). Only Model draws a left column: the
          Simulate rail became «Scenario ▾» over the canvas (Lote M). */}
      {modo === 'modelar' && <Paleta servicios={serviciosDe(modelador)} seleccion={seleccion} id={ID_REGION.izquierda} compacta={compacta} onCompacta={cambiarCompacta} />}
      {/* Divider of the left column (#406). It stays on screen when the column is hidden, so a
          double-click or Enter can bring it back. */}
      {hayIzquierda && (() => {
        const valor = compacta ? PALETA_COMPACTA : paletaAncho;
        return <div className="divisor-izquierdo" role="separator" aria-orientation="vertical" tabIndex={0} aria-label={S.app.redimensionarIzquierda}
          aria-valuemin={PALETA_COMPACTA} aria-valuemax={PALETA_MAX} aria-valuenow={valor} aria-controls={ID_REGION.izquierda}
          {...divisor({
            valor,
            signo: 1,
            oculto: !visible.izquierda,
            gesto: arrastreIzquierda,
            alternar: () => alternarRegion('izquierda'),
            resolver: (px, teclado) => {
              if (!teclado) return px < PALETA_SALTO ? PALETA_COMPACTA : limitar(px, PALETA_MIN, PALETA_MAX);
              // Arrows: below the minimum, a step left lands on 180 first and then on compact;
              // a step right from compact lands on 180.
              if (px >= PALETA_MIN) return limitar(px, PALETA_MIN, PALETA_MAX);
              return px > valor || valor > PALETA_MIN ? PALETA_MIN : PALETA_COMPACTA;
            },
            fijar: (px) => {
              setCompacta(px === PALETA_COMPACTA);
              if (px !== PALETA_COMPACTA) setPaletaAncho(px);
            },
            persistir: (px) => {
              guardarCompacta(px === PALETA_COMPACTA);
              if (px !== PALETA_COMPACTA) recordar({ paletaAncho: px });
            },
          })} />;
      })()}

      {/* «Scenario ▾» over the canvas in Simulate and Results (Lote M), and Results' own tools:
          the meta of the run, the two map layers and «Compare with…». Comparing has its own bar. */}
      {(modo === 'simular' || (modo === 'resultados' && !comparando)) && (
        <div className="c5-subbarra" role="toolbar" aria-label={modo === 'resultados' ? S.c5.resultados.barra : S.c5.escenario.lista} inert={ioBusy}>
          <SelectorEscenario
            escenarios={escenarios}
            activo={escenarioId}
            corridas={latest}
            validacion={validacion}
            ir={ir}
            onElegir={elegirEscenario}
            onDuplicar={duplicarActivo}
            onCambio={cambiarEscenario}
            onGuardar={() => { void guardar(); }}
            onProblema={(id) => { modelador?.seleccionar?.(id); }}
            enVentana={ventanaEscenario !== null ? escenarioId : null}
          />
          {/* Lote M, C6: the six named steps and the keys' hint, drawn here by the panel (design 1a). */}
          {modo === 'simular' && <>
            <span className="c6-separador" aria-hidden="true" />
            <div ref={setRanuraPasos} className="c6-ranura-pasos" />
          </>}
          {modo === 'resultados' && <>
            {corridaActual !== undefined && (
              <span className="c5-meta mono">{S.c5.resultados.meta(
                Number((corridaActual.inputs.scenario.run as Record<string, unknown> | undefined)?.replications ?? 1),
                String((corridaActual.inputs.scenario.run as Record<string, unknown> | undefined)?.seed ?? 1),
                String((corridaActual.inputs.scenario.run as Record<string, unknown> | undefined)?.baseTimeUnit ?? 's'),
              )}</span>
            )}
            <span className="c5-hueco" />
            {corrida !== null && (
              <div className="c5-capas" role="group" aria-label={S.c5.resultados.capas}>
                <button type="button" className="boton" aria-pressed={verCuellos} onClick={() => setVerCuellos(!verCuellos)}>{S.c5.resultados.mapaCalor}</button>
                <button type="button" className="boton" aria-pressed={verTokens} onClick={() => { setVerTokens(!verTokens); setReproduciendo(false); }}>{S.c5.resultados.tokens}</button>
              </div>
            )}
            <MenuComparar className="c5-comparar-con" opciones={opcionesComparar} onElegir={compararCon} etiqueta={S.c5.resultados.compararCon} titulo={S.c5.resultados.compararTitulo} />
          </>}
        </div>
      )}

      {/* La esquina inferior derecha del lienzo queda libre para la marca de agua
          «Powered by bpmn.io», que es obligatoria por la licencia de bpmn.io. */}
      <div className="zona-modelo" inert={ioBusy} style={{ visibility: comparando ? 'hidden' : 'visible' }}>
      {/* Lote M, C6: the step's short hint over the canvas (design 1a, «PASO 2 · Elige una tarea…»). */}
      {modo === 'simular' && pasoVisible !== null && (
        <p className="c6-chip-lienzo"><span className="mono">{S.c6.pasoLienzo(PASO_IDS.indexOf(pasoVisible) + 1)}</span>{pasoVisible === 'resources' && hayCarriles ? S.c7.pistaRecursosCarril : S.c6.pistasLienzo[pasoVisible]}</p>
      )}
      {tema === undefined ? (
        <div className="lienzo" />
      ) : (
        <Lienzo
          xmlInicial={pedido}
          onListo={setModelador}
          onEstado={setEstado}
          onSeleccion={setSeleccion}
        />
      )}

        {/* Controles de zoom (LILA-208). Van sobre la marca de agua, no encima: el `bottom` de
            `.zoom` en `app.css` deja libres sus 15 px inferiores derechos. */}
        <div className="zoom">
          <button type="button" className="boton icono" aria-label={S.app.acercar} title={S.app.acercar} disabled={modelador === null} onClick={() => modelador?.zoom(1.2)}>+</button>
          <button type="button" className="boton icono" aria-label={S.app.alejar} title={S.app.alejar} disabled={modelador === null} onClick={() => modelador?.zoom(1 / 1.2)}>−</button>
          <button type="button" className="boton icono" aria-label={S.app.ajustarPantalla} title={S.app.ajustarPantalla} disabled={modelador === null} onClick={() => modelador?.ajustar()}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
          </button>
        </div>
      {/* Aviso de «Validar rutas» (LILA-065): deja claro que la animación de tokens no es la
          simulación DES del motor antes de que alguien la confunda con una corrida de verdad. */}
      {/* La `key`: los colores neutros del modo se escriben en el DI al activarlo
          (`ColoresNeutrosDelTema`), y el DI gana a los colores por defecto que repinta
          `repintar()`. Como el lienzo ya no se remonta al cambiar de tema, sin esta `key` el
          diagrama se quedaba con los colores del tema anterior y la etiqueta con los del nuevo
          —texto invisible—. Remontar `TokenSim` apaga y vuelve a encender el modo, que es donde
          el módulo relee los tokens (QA de #275). No basta con `temaId`: editar un token del tema
          activo no cambia el id (LILA-114), así que la `key` lleva además los dos tokens que el
          modo congela en el DI (QA de #277). Y el idioma (LILA-210): el módulo escribe su interfaz
          una sola vez al encenderse, así que sin remontar quedaba medio lienzo en el anterior. */}
      {modo === 'modelar' && rutasActivas && (
        <TokenSim key={`${locale}|${temaId}|${tema?.tokens?.['diagram.fill'] ?? ''}|${tema?.tokens?.['diagram.stroke'] ?? ''}`} modelador={modelador} />
      )}
      {/* Results on the map (Lote M, design 05): the card when there is nothing to show yet or the
          run failed, and the time bar of the tokens over the bottom of the same canvas. */}
      {modo === 'resultados' && !comparando && tarjetaResultados}
      {modo === 'resultados' && !comparando && corrida !== null && verTokens && (
        <Replay
          modelador={modelador}
          replay={replay}
          originalIds={ir?.source.originalIds ?? {}}
          motivo={corridaActual === undefined ? S.animacion.sinCorrida : S.animacion.sinLog}
          reproduciendo={reproduciendo}
          onReproducir={setReproduciendo}
          leyenda={verCuellos ? (
            <span className="c5-leyenda" title={S.c5.tiempo.leyenda}>
              {(['low', 'mid', 'high'] as const).map((n) => <span key={n} className={`c5-nivel ${n}`}>{S.c5.tiempo.niveles[n]}</span>)}
            </span>
          ) : undefined}
        />
      )}
      {/* The top edge of the canvas (#453): validation chips on the left, the align group on the
          right; one wrapping row, so a narrow canvas drops the group below the chips instead of
          stacking one on the other. */}
      <div className="lienzo-arriba">
        {/* In Simulate and Results «Scenario ▾» carries the same chips (QA of #603: not twice). */}
        {modo === 'modelar' && (validacion.errores > 0 || validacion.avisos > 0) && (
          <div className="chips-validacion">
            {validacion.errores > 0 && (
              <button type="button" className="chip error" title={S.app.irAlPrimerProblema} disabled={validacion.primerError === null}
                onClick={() => { if (validacion.primerError !== null) modelador?.seleccionar?.(validacion.primerError); }}>
                <span className="punto" />{S.app.errores(validacion.errores)}
              </button>
            )}
            {validacion.avisos > 0 && (
              <button type="button" className="chip" title={S.app.irAlPrimerProblema} disabled={validacion.primerAviso === null}
                onClick={() => { if (validacion.primerAviso !== null) modelador?.seleccionar?.(validacion.primerAviso); }}>
                <span className="punto" />{S.app.avisos(validacion.avisos)}
              </button>
            )}
          </div>
        )}
        {/* Validate paths (LILA-065) is a Model tool since Lote M: a toggle here and in ⌘K. */}
        {modo === 'modelar' && (
          <button type="button" className="boton c5-validar-rutas" aria-pressed={rutasActivas} title={S.c5.validarRutasTitulo}
            disabled={modelador === null} onClick={() => setRutasActivas(!rutasActivas)}>
            {S.c5.validarRutas}
          </button>
        )}
        {/* Align and distribute (#453): on the canvas, not in the top bar, which is already full at
            1440 px. Disabled until bpmn-js would move something. */}
        {modo === 'modelar' && !rutasActivas && (
          <div className="alinear-grupo" role="group" aria-label={S.app.alinear}>
            {ALINEAR_IDS.map((id) => (
              <button key={id} type="button" className="boton icono" aria-label={S.atajos[id]} title={`${S.atajos[id]}${atajo(id)}`}
                disabled={!puedeAlinear(id)} onClick={() => atajos[id]()}>
                <IconoAlinear tipo={ALINEACIONES[id]} />
              </button>
            ))}
          </div>
        )}
      </div>
      </div>
      {/* The results table under the Results map (Lote M; the Simulate dock of #394 before) and
          its divider, which stays while the table is collapsed so a double-click or Enter opens it. */}
      {modo === 'resultados' && !comparando && <>
        <div className="divisor-dock" role="separator" aria-orientation="horizontal" tabIndex={0} aria-label={S.c5.tabla.redimensionar}
          aria-valuemin={DOCK_MIN} aria-valuemax={dockMax(altoVentana)} aria-valuenow={altoDock} aria-controls={ID_REGION.dock}
          {...divisor({
            valor: altoDock,
            signo: -1,
            eje: 'y',
            oculto: !visible.dock,
            gesto: arrastreDock,
            alternar: () => alternarRegion('dock'),
            resolver: (px) => limitar(px, DOCK_MIN, dockMax(window.innerHeight)),
            fijar: setDockAlto,
            persistir: (px) => recordar({ dockAlto: px }),
          })} />
        <TablaResultados
          id={ID_REGION.dock}
          ir={ir}
          corrida={corrida}
          log={corridaActual === undefined ? undefined : logs.current.get(corridaActual.id)}
          avisos={avisosDock}
          pestana={pestanaDock}
          onPestana={setPestanaDock}
          onSeleccionar={(id) => { setSeleccion(id); modelador?.seleccionar?.(id, { centrar: true }); }}
          seleccion={seleccion}
          plegada={!visible.dock}
          onPlegar={() => alternarRegion('dock')}
          detalle={ventanaResultados === null ? vistaResultados : (
            <div className="panel-desacoplado">
              <p>{S.app.resultadosEnVentana}</p>
              <button type="button" className="boton" onClick={() => ventanaResultados.focus()}>{S.app.mostrarVentana}</button>
              <button type="button" className="boton" onClick={acoplarResultados}>{S.app.acoplar}</button>
            </div>
          )}
        />
      </>}
      {/* Compare inside Results (design 06): the six deltas, the two maps and the full comparison. */}
      {comparando && (
        <section className="zona-resultados c5-zona-comparar" tabIndex={-1} aria-label={S.c5.comparar.comparando} inert={ioBusy}>
          {vistaComparar}
        </section>
      )}
      <div className="divisor" role="separator" aria-orientation="vertical" tabIndex={0} aria-label={S.app.redimensionarPanel}
        aria-valuemin={PANEL_MIN} aria-valuemax={PANEL_MAX} aria-valuenow={panelAncho} aria-controls={ID_REGION.derecha}
        {...divisor({
          valor: panelAncho,
          signo: -1,
          oculto: !visible.derecha,
          gesto: arrastre,
          alternar: () => alternarRegion('derecha'),
          resolver: anchoPanel,
          fijar: setPanelAncho,
          persistir: (px) => recordar({ panelAncho: px }),
        })} />
      <aside id={ID_REGION.derecha} className={panelAncho >= 440 ? 'panel ancho' : 'panel'} inert={ioBusy}>
        {/* In Results the panel is the run's summary (design 05): the six KPIs, the engine's
            bottlenecks and the selected task. The properties tabs say nothing about a finished run. */}
        {modo === 'resultados' ? (
          ventanaResultados !== null ? (
            <div className="panel-desacoplado">
              <p>{S.c5.resultados.enVentana}</p>
              <button type="button" className="boton" onClick={() => ventanaResultados.focus()}>{S.app.mostrarVentana}</button>
              <button type="button" className="boton" onClick={acoplarResultados}>{S.app.acoplar}</button>
            </div>
          ) : corrida !== null && ir !== null ? (
            <PanelResumen ir={ir} result={corrida.result} scenario={corrida.scenario} seleccion={seleccion}
              onSeleccionar={(id) => { setSeleccion(id); modelador?.seleccionar?.(id, { centrar: true }); }} />
          ) : <p className="vacio c5-resumen-vacio">{S.app.sinResultados}</p>
        ) : <>
        <nav className="pestanas">
          {PESTANA_IDS.map((p) => (
            <button
              key={p}
              type="button"
              className={p === pestana ? 'pestana activa' : 'pestana'}
              onClick={() => {
                setPestana(p);
              }}
            >
              {S.app.pestanas[p]}
            </button>
          ))}
        </nav>
        {/* In Simulate the scenario panel stays mounted behind Properties and Documentation (C6):
            it draws the sub-bar's steps, so they must not vanish with the tab. */}
        {(pestana === 'simulacion' || modo === 'simular') && (
          <div className="simulacion" hidden={pestana !== 'simulacion'}>
            {/* Correr, el progreso y cancelar viven en la barra superior (#237): la acción
                primaria de la app es una sola y está siempre a la vista. */}
            {sim.tipo === 'error' && (
              <p role="alert" className="error">
                {S.app.errorSimular(sim.mensaje)}
              </p>
            )}
            {/* The bottlenecks switch moved to Results' «Heat map» (Lote M); the main one is still
                named here once there is a run, as a pointer to it. */}
            {corrida !== null && nombreDeCuello(corrida.result.bottlenecks[0]?.elementId, ir, avanzado) !== undefined && (
              <p className="vacio">{`${S.c5.resultados.cuellos}: ${nombreDeCuello(corrida.result.bottlenecks[0]?.elementId, ir, avanzado)}`}</p>
            )}
            {ventanaEscenario === null ? panelEscenario : (
              <div className="panel-desacoplado">
                <p>{S.app.enVentanaAparte}</p>
                <button type="button" className="boton" onClick={() => ventanaEscenario.focus()}>{S.app.mostrarVentana}</button>
                <button type="button" className="boton" onClick={acoplar}>{S.app.acoplar}</button>
              </div>
            )}
          </div>
        )}
        {pestana !== 'simulacion' && (
          <PanelPropiedades
            key={`${projectId}:${procesos[activo]?.slug ?? ''}`}
            modelador={modelador}
            pestana={pestana}
            avisos={validacion.avisos}
            avanzado={avanzado}
            simulacion={{
              datos: (id) => {
                const { resuelto, error } = escenarioResuelto(escenarioId, escenarios);
                return datosVistaRapida({
                  id, ir, S, escenario: error === null ? resuelto as Record<string, unknown> : null,
                  resultado: corridaActual?.result ?? null,
                  log: corridaActual === undefined ? undefined : logs.current.get(corridaActual.id),
                });
              },
              onEditar: (paso) => {
                setPasoPedido(paso);
                elegirModo('simular');
                ventanaEscenario?.focus();
              },
            }}
          />
        )}
        </>}
      </aside>

      <PestanasProcesos
        idRegion={ID_REGION.diagramas}
        procesos={procesos.length > 1 ? procesos : [{ slug: processSlug(projectName), name: projectName }]}
        activo={procesos.length > 1 ? activo : 0}
        archivo={archivo}
        deshabilitado={ioBusy || modelador === null}
        origen={origen === null ? null : procesos.find((p) => p.slug === origen)?.name ?? null}
        onVolver={() => { const i = procesos.findIndex((p) => p.slug === origen); if (i >= 0) void cambiarProceso(i); }}
        onCambiar={(i) => void cambiarProceso(i)}
        onNuevo={(nombre) => void nuevoProceso(nombre)}
        onRenombrar={renombrarProceso}
        onBorrar={(i) => void borrarProceso(i)}
        onCerrarProyecto={() => void projectAction('new')}
      />

      {/* Barra de estado del artefacto: validación, escenario y semilla a la izquierda; densidad
          y zoom a la derecha. Los mensajes largos (E/S, tema, importación) van al final para no
          descolocar esa retícula. Los conteos son los mismos que los chips del lienzo (#241). */}
      <footer id={ID_REGION.estado} className="estado">
        {/* #430: the counters are the live lint, not the Run gate; a failed Run still marks the chip. */}
        <span className={`marca${validacion.errores > 0 || sim.tipo === 'error' ? ' error' : ''}`}
          title={sim.tipo === 'error' ? S.app.errorSimular(sim.mensaje) : undefined}>{S.app.errores(validacion.errores)}</span>
        <span className={`marca${validacion.avisos > 0 ? ' aviso' : ''}`}>{S.app.avisos(validacion.avisos)}</span>
        <span className="separador" />
        <span>{S.app.escenario} <span className="acento">{etiquetaEscenario(escenarioId, escenarios)}</span></span>
        {/* The seed of the run on screen when there is one (an agent may have run with `--seed`),
            otherwise the one the next run would use. */}
        <span>{S.app.semilla(corridaActual !== undefined
          ? String((corridaActual.inputs.scenario.run as Record<string, unknown> | undefined)?.seed ?? 1)
          : semillaEscenario(escenarioId, escenarios))}</span>
        <span className="hueco" />
        <span>{S.app.densidadEstado(S.app.densidadNombre(densidad))}</span>
        <button
          type="button"
          className="enlace"
          onClick={() => {
            modelador?.ajustar();
          }}
        >
          {S.app.zoom(Math.round(estado.zoom * 100))}
        </button>
        {suelto && (
          <span className="aviso">{S.app.diagramaSuelto}</span>
        )}
        {avisoLlamada !== null && <span role="status" className="aviso">{avisoLlamada}</span>}
        {cambioExterno && (
          <span role="alert" className="aviso cambio-externo">
            {S.app.cambioExterno}{' '}
            <button type="button" className="enlace" disabled={ioBusy} onClick={() => void recargar(true)}>{S.app.recargarCambioExterno}</button>{' '}
            <button type="button" className="enlace" onClick={() => { setCambioExterno(false); modelador?.enfocar?.(); }}>{S.app.mantenerMios}</button>
          </span>
        )}
        {ioError !== null && (
          <span role="alert" className="error">
            {ioError}
            {/* #568: the error says «Reload»; after «Keep mine» the notice with that button is gone. */}
            {adapter?.reload !== undefined && ioError.startsWith('E-CAMBIO-EXTERNO') && (
              <>{' '}<button type="button" className="enlace" disabled={ioBusy} onClick={() => void recargar(true)}>{S.app.recargarCambioExterno}</button></>
            )}
          </span>
        )}
        {errorSimOculto !== null && (
          <span role="alert" className="error corrida-fallida" title={errorSimOculto}>{S.app.errorSimular(errorSimOculto.split('\n')[0]!)}</span>
        )}
        {botonHuerfanas}
        {perdidasAlExportar.length > 0 && (
          <span role="alert" className="error">
            {S.app.perdidaAlExportar(perdidasAlExportar.length, perdidasAlExportar.join(' · '))}
          </span>
        )}
        {estado.avisos - estado.perdidas.length > 0 && (
          <span role="alert" className="aviso">
            {S.app.avisosAlImportar(estado.avisos - estado.perdidas.length)}
          </span>
        )}
        {estado.error !== null && (
          <span role="alert" className="error">{S.app.errorAbrirDiagrama(estado.error)}</span>
        )}
        {avisoTema !== null && (
          <span role="alert" className="error">{S.app.errorTema(avisoTema)}</span>
        )}
      </footer>
    </div>
  );
}

