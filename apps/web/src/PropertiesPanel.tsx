/**
 * Panel de propiedades propio (LILA-060). Dos pestañas del panel derecho:
 *
 * - **Propiedades**: nombre (editable), tipo e id (solo lectura).
 * - **Documentación**: `bpmn:documentation` y los elementos `lila:` de `docs/BPMN_EXTENSION.md`
 *   (`responsibility` con su RACI, y `systemRef`, `documentRef`, `riskRef`, `controlRef`,
 *   `kpiRef`, `input` y `output`, todos multivalor).
 *
 * No hay diálogos: se edita en vivo y cada cambio pasa por `modeling`, así que el `commandStack`
 * de bpmn-js lo apila y Cmd+Z lo deshace.
 *
 * Aquí no se toca XML. `packages/engine/src/bpmn/annotate.ts` escribe lo mismo sobre el XML como
 * cadena (para la CLI); este panel escribe sobre el moddle vivo que bpmn-js tiene en memoria, y
 * el XML sale luego de `saveXML`. Las reglas son las mismas: los `extensionElements` ajenos
 * (`bizagi:`, `bpsim:`, …) se conservan intactos y solo se tocan los `lila:`.
 *
 * Las funciones que escriben en el moddle están fuera del componente y no dependen de React ni
 * de bpmn-js: por eso `propiedades.test.ts` puede ejercitarlas con bpmn-moddle a secas.
 *
 * Los literales van escritos donde se usan: `strings.es.ts` es LILA-066.
 */
import { documentationHolder } from '@lila-modeler/engine/bpmn';
import { isExpanded } from 'bpmn-js/lib/util/DiUtil';
import { useEffect, useReducer, useRef, useState } from 'react';
import { ANCHO_MAXIMO, ANCHO_MINIMO, conAncho, problemaDeMedida } from './ancho';
import { carrilesDe, eje, elementosDe, nombreCarril, tamanoMinimo, TAMANO_MAXIMO, TAMANO_MINIMO, vertical, type Forma } from './carriles';
import type { Elemento, Modelador, Servicios } from './Modeler';
import { atajoPorId, etiqueta, MAC } from './atajos';
import { AtributosDelElemento } from './AtributosExtendidos';
import { COLORES, colorComun, pintable, type ColorId, type ElementoColoreable } from './colores';
import { iconoDeTipo } from './Paleta';
import { strings, useStrings } from './i18n';
import type { PestanaId } from './ids';
import type { Strings } from './strings.types';
import type { VistaRapidaDatos } from './vistaRapida';

/* ------------------------------------------------------------------ *
 * Modelo: lo mínimo de bpmn-js que hace falta para leer y escribir.
 * ------------------------------------------------------------------ */

/** Un elemento del moddle (el `businessObject` de una figura, o un hijo suyo). */
export interface ElementoModdle {
  $type: string;
  $parent?: unknown;
  $descriptor?: { propertiesByName?: Record<string, unknown> };
  id?: string;
  name?: string;
  text?: string;
  /** `lila:responsibility`. */
  type?: string;
  /** `lila:responsibility`. */
  roleRef?: string;
  /** `lila:systemRef` y compañía. */
  ref?: string;
  /** `lila:versionTag`. */
  value?: string;
  /** Proceso ejecutado por un `bpmn:Participant`. */
  processRef?: ElementoModdle;
  /** Lectura genérica de moddle, para los atributos de extensión (`lila:expand`). */
  get?: (nombre: string) => unknown;
  documentation?: ElementoModdle[];
  extensionElements?: ElementoModdle;
  values?: ElementoModdle[];
  /** De un evento intermedio de captura o de límite: qué lo dispara (temporizador, mensaje…),
   * para elegir su icono (`CabeceraElemento`, QA de la ronda 1 de #392). */
  eventDefinitions?: ElementoModdle[];
}

/** Una figura o conexión del lienzo. */
export interface ElementoLienzo {
  id: string;
  type: string;
  businessObject: ElementoModdle;
  /**
   * Presente cuando este elemento es la etiqueta flotante de otra figura o conexión: bpmn-js le
   * da `type: 'label'` y un id con sufijo `_label` (`BpmnImporter.addLabel`), y aquí apunta a la
   * figura de verdad. La cabecera del panel sin selección lo resuelve para no enseñar «label» ni
   * el id de la etiqueta (QA de la ronda 1 de #392).
   */
  labelTarget?: ElementoLienzo;
}

/**
 * Los dos servicios de bpmn-js que se usan para escribir, en su forma mínima. El tipo es
 * estructural a propósito: el test los sustituye por bpmn-moddle, que hace lo mismo sin el
 * `commandStack` ni el repintado.
 */
export interface Escritor {
  modeling: {
    updateProperties(elemento: ElementoLienzo, propiedades: Record<string, unknown>): void;
    updateModdleProperties(
      elemento: ElementoLienzo,
      moddle: ElementoModdle,
      propiedades: Record<string, unknown>,
    ): void;
  };
  bpmnFactory: {
    create(tipo: string, atributos?: Record<string, unknown>): ElementoModdle;
  };
  /** Several `modeling` calls as one undoable command (`lote.ts`, #509); absent in bare benches. */
  lote?: ((hacer: () => void) => void) | undefined;
}

/* ------------------------------------------------------------------ *
 * Escritura sobre el moddle. Sin React, sin bpmn-js.
 * ------------------------------------------------------------------ */

/**
 * Devuelve el `bpmn:extensionElements` del elemento, creándolo si no lo tenía. Nunca sustituye
 * uno existente: lo que ya hubiera dentro (incluidas las extensiones ajenas) se queda.
 */
function normalizarReferencias(atributos: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(atributos).map(([nombre, valor]) => [
      nombre,
      (nombre === 'ref' || nombre === 'roleRef') && typeof valor === 'string'
        ? valor.trim()
        : valor,
    ]),
  );
}

/** Los hijos de `extensionElements` de ese tipo, en el orden del archivo. */
export function leerExtensiones(elemento: ElementoLienzo, tipo: string): ElementoModdle[] {
  const valores = elemento.businessObject.extensionElements?.values ?? [];
  return valores.filter((v) => v.$type === tipo);
}

/** Añade un `lila:*` al final de `extensionElements`. */
export function anadirExtension(
  escritor: Escritor,
  elemento: ElementoLienzo,
  tipo: string,
  atributos: Record<string, unknown>,
): ElementoModdle {
  const bo = elemento.businessObject;
  const hijo = escritor.bpmnFactory.create(tipo, normalizarReferencias(atributos));
  const existente = bo.extensionElements;
  if (existente === undefined) {
    // Crear contenedor e hijo antes del único comando evita que un undo deje un
    // `extensionElements` vacío al deshacer la primera extensión.
    const nuevo = escritor.bpmnFactory.create('bpmn:ExtensionElements', { values: [hijo] });
    nuevo.$parent = bo;
    hijo.$parent = nuevo;
    escritor.modeling.updateModdleProperties(elemento, bo, { extensionElements: nuevo });
    return hijo;
  }

  const ext = existente;
  hijo.$parent = ext;
  escritor.modeling.updateModdleProperties(elemento, ext, {
    values: [...(ext.values ?? []), hijo],
  });
  return hijo;
}

/** Quita un `lila:*`. El resto de `extensionElements` no se toca. */
export function quitarExtension(
  escritor: Escritor,
  elemento: ElementoLienzo,
  hijo: ElementoModdle,
): void {
  const ext = elemento.businessObject.extensionElements;
  if (ext === undefined) return;
  escritor.modeling.updateModdleProperties(elemento, ext, {
    values: (ext.values ?? []).filter((v) => v !== hijo),
  });
}

/** Cambia atributos de un `lila:*` que ya está puesto. */
export function editarExtension(
  escritor: Escritor,
  elemento: ElementoLienzo,
  hijo: ElementoModdle,
  atributos: Record<string, unknown>,
): void {
  escritor.modeling.updateModdleProperties(
    elemento,
    hijo,
    normalizarReferencias(atributos),
  );
}

/**
 * BPMN admite varios `bpmn:documentation` por elemento; se leen todos, en orden, igual que hace
 * `readAnnotations` del motor.
 */
export function leerDocumentacion(elemento: ElementoLienzo): string {
  return (elemento.businessObject.documentation ?? [])
    .map((doc) => doc.text ?? '')
    .filter((t) => t !== '')
    .join('\n');
}

/**
 * Escribe la documentación como un solo hijo. Si ya había exactamente uno se reescribe su texto
 * en vez de añadir otro —eso es lo que garantiza que no se dupliquen—; si había varios, se
 * colapsan en uno, que es lo mismo que hace `annotateElement`. La cadena vacía la borra.
 */
export function escribirDocumentacion(
  escritor: Escritor,
  elemento: ElementoLienzo,
  texto: string,
): void {
  const bo = elemento.businessObject;
  const previas = bo.documentation ?? [];
  const [primera] = previas;

  if (texto === '') {
    escritor.modeling.updateProperties(elemento, { documentation: [] });
    return;
  }
  if (previas.length === 1 && primera !== undefined) {
    escritor.modeling.updateModdleProperties(elemento, primera, { text: texto });
    return;
  }
  const doc = escritor.bpmnFactory.create('bpmn:Documentation', { text: texto });
  doc.$parent = bo;
  escritor.modeling.updateProperties(elemento, { documentation: [doc] });
}

/** Cambia el `name`, que es una propiedad BPMN normal y no una extensión. */
export function escribirNombre(
  escritor: Escritor,
  elemento: ElementoLienzo,
  nombre: string,
): void {
  escritor.modeling.updateProperties(elemento, { name: nombre });
}

/** `bpmn:TextAnnotation` usa `text`, no la propiedad `name` de los flow nodes. */
export function escribirTextoAnotacion(
  escritor: Escritor,
  elemento: ElementoLienzo,
  texto: string,
): void {
  escritor.modeling.updateProperties(elemento, { text: texto });
}

/** Proceso seleccionado directamente o asociado al pool seleccionado. */
export function procesoRelacionado(elemento: ElementoLienzo): ElementoLienzo | undefined {
  if (elemento.businessObject.$type === 'bpmn:Process') return elemento;
  const processRef = elemento.businessObject.processRef;
  // The same rule as the engine's `annotateLilaElement` (`documentationHolder`, #559): a pool with
  // a process documents it there; anything else has no related process.
  const titular = documentationHolder({
    id: elemento.id,
    type: elemento.businessObject.$type,
    processRef: processRef?.id,
  });
  if (processRef === undefined || titular === elemento.id) return undefined;
  return { id: titular, type: processRef.$type, businessObject: processRef };
}

/**
 * R-PLAN-6: si la call activity ejecuta en la simulación el proceso al que llama
 * (`lila:expand="true"`, `docs/BPMN_EXTENSION.md`).
 */
export function leerEjecutaLlamado(elemento: ElementoLienzo): boolean {
  return elemento.businessObject.get?.('lila:expand') === true;
}

/** Marca o desmarca `lila:expand`; desmarcado, el atributo desaparece del XML (R-PLAN-4). */
export function escribirEjecutaLlamado(escritor: Escritor, elemento: ElementoLienzo, valor: boolean): void {
  escritor.modeling.updateProperties(elemento, { 'lila:expand': valor ? true : undefined });
}

export function leerVersionTag(elemento: ElementoLienzo): string {
  return leerExtensiones(elemento, 'lila:VersionTag')[0]?.value ?? '';
}

export function escribirVersionTag(
  escritor: Escritor,
  proceso: ElementoLienzo,
  value: string,
): void {
  const [existente] = leerExtensiones(proceso, 'lila:VersionTag');
  const limpio = value.trim();
  if (limpio === '') {
    if (existente !== undefined) quitarExtension(escritor, proceso, existente);
    return;
  }
  if (existente === undefined) {
    anadirExtension(escritor, proceso, 'lila:VersionTag', { value: limpio });
  } else {
    editarExtension(escritor, proceso, existente, { value: limpio });
  }
}

/* ------------------------------------------------------------------ *
 * Etiquetas.
 * ------------------------------------------------------------------ */

/** Tipos RACI de `lila:responsibility` (`docs/BPMN_EXTENSION.md` § 2), en el idioma activo. */
export const raci = (): Strings['propiedades']['raci'] => strings().propiedades.raci;

/**
 * Los `lila:*Ref` que son una referencia suelta al catálogo, con su etiqueta y el texto de
 * ayuda del campo. El selector desde el catálogo es LILA-093; aquí el id se escribe a mano.
 */
export const referencias = (): Strings['propiedades']['referencias'] => strings().propiedades.referencias;

/** Nombre legible del `$type` en el idioma activo; si no está en la tabla, el tipo sin el prefijo. */
export function nombreDeTipo(tipo: string): string {
  return strings().propiedades.tipos[tipo] ?? tipo.replace(/^bpmn:/, '');
}

/* ------------------------------------------------------------------ *
 * Componente.
 * ------------------------------------------------------------------ */

interface Props {
  /** `null` mientras el lienzo no ha terminado de montarse. */
  modelador: Modelador | null;
  pestana: Exclude<PestanaId, 'simulacion'>;
  /**
   * Avisos de ahora mismo, para la sección «Proceso» de la cabecera sin selección (diseño 2d).
   * Es `validacion.avisos` de `App.tsx`: este panel no tiene otra vía para llegar a ese número
   * —no conoce el escenario activo ni el lint—, así que se lo pasan de fuera.
   */
  avisos?: number;
  /**
   * Ajuste «Avanzado» (#447/#471): con él apagado la cabecera enseña solo el tipo legible y la
   * fila Id se oculta —coherente con el resto del panel de escenario, ⌘K y la línea de cuello—;
   * con él encendido, como siempre (`tipo · id` + fila Id visible y copiable).
   */
  avanzado?: boolean;
  /**
   * #396: the «Quick view · simulation» block. `datos` is computed by the shell from the active
   * scenario and its last run (`vistaRapida.ts`) for the canvas id of the selected element, and
   * answers `null` for anything the simulation does not time — then the block is not drawn.
   * `onEditar` switches to Simulate on that step. Without it, no block at all.
   */
  simulacion?: {
    datos: (id: string) => VistaRapidaDatos | null;
    onEditar: (paso: 'times' | 'resources' | 'routes') => void;
  };
}

export function PanelPropiedades({ modelador, pestana, avisos = 0, avanzado = false, simulacion }: Props): React.JSX.Element {
  const S = useStrings();
  const [seleccion, setSeleccion] = useState<ElementoLienzo[]>([]);
  // El moddle no es estado de React: se lee en cada render. Este contador es lo que fuerza a
  // releerlo cuando algo cambia, venga del panel o del lienzo.
  const [, refrescar] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (modelador === null) return;
    const leerSeleccion = (): void => {
      const elegidos = modelador.servicios.selection.get() as ElementoLienzo[];
      const raiz = modelador.servicios.rootElement?.() as ElementoLienzo | undefined;
      setSeleccion(
        elegidos.length === 0 && raiz?.businessObject.$type === 'bpmn:Process'
          ? [raiz]
          : elegidos,
      );
    };

    // Al montar puede haber ya algo seleccionado: `selection.changed` solo avisa de los cambios.
    leerSeleccion();
    const desuscribir = [
      modelador.suscribir(['selection.changed'], leerSeleccion),
      // Deshacer, edición directa en el lienzo o un import nuevo cambian el moddle por fuera
      // del panel; sin esto los campos seguirían enseñando lo anterior.
      modelador.suscribir(['element.changed', 'elements.changed', 'import.done'], refrescar),
    ];
    return () => {
      for (const off of desuscribir) off();
    };
  }, [modelador]);

  const elemento = seleccion.length === 1 ? seleccion[0] : undefined;

  // Sin lienzo, o varios elementos a la vez: el mensaje suelto de siempre. Lo de varios sigue
  // sin acción propia (LILA-060); la cabecera rica de abajo es solo para «nada» o «uno».
  if (modelador === null) return <p className="vacio">{S.propiedades.sinSeleccion}</p>;
  if (seleccion.length > 1) {
    // Colour is the one action that works on several at once (#452): one command, one ⌘Z.
    const pintar = modelador.servicios.colores?.pintar;
    return (
      <>
        <p className="vacio">{S.propiedades.variosSeleccionados(seleccion.length)}</p>
        {pintar !== undefined && (
          <div className="campos">
            <Colores elementos={seleccion} pintar={pintar} refrescar={refrescar} />
          </div>
        )}
      </>
    );
  }

  if (elemento === undefined) {
    return <PanelVacio registro={modelador.servicios.elementRegistry} avisos={avisos} />;
  }

  return (
    <>
      <CabeceraElemento elemento={elemento} avanzado={avanzado} simulacion={simulacion} />
      {pestana === 'propiedades' ? (
        <Propiedades elemento={elemento} escritor={modelador.servicios} refrescar={refrescar} avanzado={avanzado} pintar={modelador.servicios.colores?.pintar} ancho={modelador.servicios.ancho} carriles={modelador.servicios.carriles} raiz={modelador.servicios.rootElement?.() as ElementoLienzo | undefined} />
      ) : (
        <Documentacion elemento={elemento} escritor={modelador.servicios} refrescar={refrescar} />
      )}
    </>
  );
}

/**
 * Cabecera sin selección (diseño «Turno 2», bloque 2d): un resumen del proceso —tamaño y
 * avisos— y los atajos que ya funcionan en la app. Solo entra por aquí cuando la raíz visible
 * no es un `bpmn:Process` (si lo es, `leerSeleccion` de arriba la elige sola): en un diagrama
 * con pools es donde de verdad se puede tener el lienzo abierto sin nada elegido.
 *
 * La vista rápida de simulación (#396) va en la cabecera **con** un elemento elegido
 * (`VistaRapida`), que es donde el diseño la pone: sin selección no hay actividad de la que hablar.
 */
function PanelVacio({ registro, avisos }: { registro: Servicios['elementRegistry']; avisos: number }): React.JSX.Element {
  const S = useStrings();
  // Una figura, no una conexión: `Paleta.tsx` distingue una conexión por que no tiene caja
  // —sin `width`/`height`—, pero bpmn-js sí le pone un `width`/`height` de fábrica a una
  // conexión (los de su caja envolvente), así que ese par por sí solo contaba de más (QA de la
  // ronda 2 de #392: 29 en vez de 14). `waypoints` es lo que de verdad solo tiene una conexión
  // (`bpmn:SequenceFlow`, `bpmn:MessageFlow`, las asociaciones). Sin la raíz (no tiene padre), sin
  // las etiquetas externas y sin pools/carriles, que llevan su propia fila (QA de la ronda 1:
  // «Elements» solo cuenta lo que de verdad se ve como un nodo del proceso).
  const esFigura = (el: Elemento): boolean =>
    el.parent != null && el.labelTarget == null && el.waypoints == null
    && el.width !== undefined && el.height !== undefined;
  const elementos = registro.filter(
    (el) => esFigura(el) && el.type !== 'bpmn:Lane' && el.type !== 'bpmn:Participant',
  ).length;
  const carriles = registro.filter((el) => el.type === 'bpmn:Lane');
  // Un pool sin carriles propios sigue siendo una fila de esta cuenta —es donde vive el proceso
  // cuando no está subdividido—; uno que sí los tiene ya está representado por ellos, para no
  // contarlo dos veces. El padre de un carril, en diagram-js, es el pool que lo dibuja.
  const poolsConCarriles = new Set(carriles.map((el) => el.parent));
  const poolsSinCarriles = registro.filter((el) => el.type === 'bpmn:Participant' && !poolsConCarriles.has(el));
  const poolsYCarriles = carriles.length + poolsSinCarriles.length;
  return (
    <div className="propiedades-vacio">
      <p className="propiedades-vacio-titulo">{S.propiedades.nadaSeleccionado}</p>
      <p className="propiedades-vacio-pista">{S.propiedades.pistaSeleccion}</p>
      <section className="propiedades-seccion">
        <h3>{S.propiedades.proceso}</h3>
        <FilaResumen etiqueta={S.propiedades.elementos} valor={elementos} />
        <FilaResumen etiqueta={S.propiedades.carriles} valor={poolsYCarriles} />
        <FilaResumen etiqueta={S.propiedades.avisos} valor={avisos} />
      </section>
      <section className="propiedades-seccion">
        <h3>{S.propiedades.atajos}</h3>
        {/* Two entries of the one shortcut map (#413); the full list lives in Settings and in
            docs/SHORTCUTS.md. `ValidationMarkers.ts` shows the same pair on the canvas. */}
        <FilaResumen etiqueta={S.propiedades.renombrar} valor={<kbd>{etiqueta(atajoPorId('renombrar'), MAC)}</kbd>} />
        <FilaResumen etiqueta={S.app.pestanas.propiedades} valor={<kbd>{etiqueta(atajoPorId('irPanel'), MAC)}</kbd>} />
      </section>
    </div>
  );
}

/** Una fila «etiqueta a la izquierda, valor mono a la derecha» de la cabecera sin selección. */
function FilaResumen({ etiqueta, valor }: { etiqueta: string; valor: React.ReactNode }): React.JSX.Element {
  return (
    <div className="propiedades-fila">
      <span>{etiqueta}</span>
      <output className="mono">{valor}</output>
    </div>
  );
}

/**
 * Cabecera con un elemento elegido (diseño 2d): su icono de la paleta, el nombre (o el tipo
 * legible si no tiene) y la línea técnica `$type · id`. `Propiedades`/`Documentacion` no cambian:
 * esto solo se pinta encima de las dos.
 *
 * Con «Avanzado» apagado (#471, must-fix del QA de #480) la línea técnica enseña el tipo
 * **legible** (`nombreDeTipo`, sin `mono`: eso es para ids y números, no para prosa) en vez del
 * `$type` crudo (`bpmn:Task`) —sigue siendo lo único que le dice el tipo a quien no conoce el
 * `$type`— y se omite del todo si coincide con el nombre ya enseñado arriba (un elemento sin
 * nombre repetiría «Sequence flow / Sequence flow»). El id sigue visible (y copiable, no
 * editable) en la fila «Id» de `Propiedades` cuando el ajuste está encendido, coherente con #447.
 */
function CabeceraElemento({ elemento, avanzado, simulacion }: {
  elemento: ElementoLienzo;
  avanzado: boolean;
  simulacion?: Props['simulacion'];
}): React.JSX.Element {
  // Un clic en la etiqueta flotante selecciona la etiqueta, no la figura: sin esto el encabezado
  // enseñaría el `type` genérico `'label'` y el id con el sufijo `_label` en vez de los de verdad.
  const real = elemento.type === 'label' && elemento.labelTarget !== undefined ? elemento.labelTarget : elemento;
  // Solo hace falta para el evento intermedio de captura y el de límite (`iconoDeTipo`); el
  // resto de tipos lo ignora.
  const eventDefinitionType = real.businessObject.eventDefinitions?.[0]?.$type;
  const icono = iconoDeTipo(real.type, eventDefinitionType);
  const nombre = real.businessObject.name?.trim() || nombreDeTipo(real.type);
  const tipoLegible = nombreDeTipo(real.type);
  const lineaTecnica = avanzado ? `${real.type} · ${real.id}` : tipoLegible;
  const datos = simulacion?.datos(real.id) ?? null;
  return (
    <>
      <div className="propiedades-cabecera">
        {icono !== undefined && <span className={`bpmn-icon-${icono}`} aria-hidden="true" />}
        <div>
          <div className="propiedades-cabecera-nombre">{nombre}</div>
          {(avanzado || lineaTecnica !== nombre) && (
            <div className={avanzado ? 'propiedades-cabecera-tipo mono' : 'propiedades-cabecera-tipo'}>
              {lineaTecnica}
            </div>
          )}
        </div>
      </div>
      {datos !== null && simulacion !== undefined && <VistaRapida datos={datos} onEditar={simulacion.onEditar} />}
    </>
  );
}

/**
 * #396: «Quick view · simulation» (design 2d) — what the active scenario says about this activity
 * and how long it waited in the last run, read-only, with a way into the step that edits it.
 */
function VistaRapida({ datos, onEditar }: {
  datos: VistaRapidaDatos;
  onEditar: (paso: 'times' | 'resources' | 'routes') => void;
}): React.JSX.Element {
  const S = useStrings();
  const P = S.propiedades;
  if (datos.rutas !== undefined) {
    const R = S.rutas;
    return (
      <section className="propiedades-seccion vista-rapida" aria-label={R.propiedadesTitulo}>
        <h3>{R.propiedadesTitulo}</h3>
        <p className={datos.rutas.cuadra ? 'vista-rapida-rutas' : 'vista-rapida-rutas error'}>{datos.rutas.resumen}</p>
        <div className="vista-rapida-enlaces">
          <button type="button" className="enlace" onClick={() => { onEditar('routes'); }}>{R.editarReparto}</button>
        </div>
      </section>
    );
  }
  return (
    <section className="propiedades-seccion vista-rapida" aria-label={P.vistaRapida}>
      <h3>{P.vistaRapida}</h3>
      <FilaResumen etiqueta={P.vistaTiempo} valor={datos.tiempo} />
      {datos.recurso !== null && <FilaResumen etiqueta={P.vistaRecurso} valor={datos.recurso} />}
      <FilaResumen
        etiqueta={datos.espera === null || datos.espera.p95 ? P.vistaEsperaP95 : P.vistaEsperaMedia}
        valor={datos.espera === null ? P.vistaSinCorrida : datos.espera.texto}
      />
      <div className="vista-rapida-enlaces">
        <button type="button" className="enlace" onClick={() => { onEditar('times'); }}>{P.editarEnTiempos}</button>
        {datos.recurso !== null && (
          <button type="button" className="enlace" onClick={() => { onEditar('resources'); }}>{P.editarEnRecursos}</button>
        )}
      </div>
    </section>
  );
}

interface PropsPestana {
  elemento: ElementoLienzo;
  escritor: Escritor;
  refrescar: () => void;
}

function Propiedades({
  elemento,
  escritor,
  refrescar,
  avanzado = false,
  pintar,
  ancho,
  carriles,
  raiz,
}: PropsPestana & {
  avanzado?: boolean;
  pintar?: ((elementos: ElementoColoreable[], color: ColorId | null) => void) | undefined;
  ancho?: Servicios['ancho'];
  /** Lane operations (#596): the lane list of a pool or lane, and a lane's size. */
  carriles?: Servicios['carriles'];
  /** The canvas root, where the extended attribute definitions are found (#509). */
  raiz?: ElementoLienzo | undefined;
}): React.JSX.Element {
  const S = useStrings();
  const [copiado, setCopiado] = useState(false);
  const bo = elemento.businessObject;
  // `bpmn:association` y algún artefacto más no tienen atributo `name`: escribírselo produciría
  // un XML que no valida contra el esquema BPMN.
  const admiteNombre = bo.$descriptor?.propertiesByName?.name !== undefined;
  const esAnotacion = bo.$type === 'bpmn:TextAnnotation';
  const proceso = procesoRelacionado(elemento);
  // A floating label's own `type`/`id` are the diagram's `_label` shape, not the labelled
  // element's — same resolution as `CabeceraElemento` (#485).
  const real = elemento.type === 'label' && elemento.labelTarget !== undefined ? elemento.labelTarget : elemento;

  return (
    <div className="campos">
      {esAnotacion ? (
        <label className="campo">
          <span>{S.propiedades.textoAnotacion}</span>
          <textarea
            aria-label={S.propiedades.textoAnotacion}
            rows={4}
            value={bo.text ?? ''}
            onChange={(e) => {
              escribirTextoAnotacion(escritor, elemento, e.target.value);
              refrescar();
            }}
          />
        </label>
      ) : (
        <label className="campo">
          <span>{S.propiedades.nombre}</span>
          <input
            type="text"
            value={bo.name ?? ''}
            disabled={!admiteNombre}
            placeholder={admiteNombre ? S.propiedades.sinNombre : S.propiedades.tipoSinNombre}
            onChange={(e) => {
              // ponytail: una entrada del `commandStack` por pulsación, así que Cmd+Z deshace
              // letra a letra. Es lo que hace el panel de bpmn-js. Agrupar las pulsaciones
              // seguidas en un solo comando es un ticket propio si llega a molestar.
              escribirNombre(escritor, elemento, e.target.value);
              refrescar();
            }}
          />
        </label>
      )}

      {proceso !== undefined && proceso !== elemento && (
        <label className="campo">
          <span>{S.propiedades.nombreProceso}</span>
          <input
            type="text"
            aria-label={S.propiedades.nombreProceso}
            value={proceso.businessObject.name ?? ''}
            onChange={(e) => {
              escribirNombre(escritor, proceso, e.target.value);
              refrescar();
            }}
          />
        </label>
      )}

      <div className="campo">
        <span>{S.propiedades.tipo}</span>
        <output>{nombreDeTipo(real.type)}</output>
      </div>

      {bo.$type === 'bpmn:CallActivity' && (
        <label className="campo" title={S.propiedades.ejecutarLlamadoAyuda}>
          <span>{S.propiedades.ejecutarLlamado}</span>
          <input
            type="checkbox"
            aria-label={S.propiedades.ejecutarLlamado}
            checked={leerEjecutaLlamado(elemento)}
            onChange={(e) => {
              escribirEjecutaLlamado(escritor, elemento, e.target.checked);
              refrescar();
            }}
          />
        </label>
      )}

      {avanzado && (
        <div className="campo">
          <span>{S.propiedades.id}</span>
          <div className="fila">
            <output className="mono">{real.id}</output>
            <button
              type="button"
              className="boton"
              onClick={() => {
                // Sin contexto seguro (la demo servida por http desde otra máquina) el navegador
                // no expone `navigator.clipboard`, y con el permiso denegado `writeText` rechaza:
                // ni una cosa ni la otra pueden tumbar el panel. El id se queda a la vista y se
                // copia a mano, que es lo que se puede hacer ahí.
                const portapapeles = navigator.clipboard as Clipboard | undefined;
                void portapapeles
                  ?.writeText(real.id)
                  .then(() => {
                    setCopiado(true);
                    setTimeout(() => {
                      setCopiado(false);
                    }, 1200);
                  })
                  .catch(() => undefined);
              }}
            >
              {copiado ? S.propiedades.copiado : S.propiedades.copiar}
            </button>
          </div>
        </div>
      )}

      {ancho !== undefined && conAncho(real) && <CampoAncho key={real.id} forma={real as ElementoLienzo & Caja} ancho={ancho} refrescar={refrescar} />}

      {carriles !== undefined && esCarrilConTamano(real) && <CampoTamanoCarril key={real.id} carril={real as unknown as Forma} carriles={carriles} refrescar={refrescar} />}

      {carriles !== undefined && <ListaCarriles elemento={real} carriles={carriles} escritor={escritor} refrescar={refrescar} />}

      {pintar !== undefined && <Colores elementos={[elemento]} pintar={pintar} refrescar={refrescar} />}

      {raiz !== undefined && <AtributosDelElemento elemento={real} raiz={raiz} escritor={escritor} refrescar={refrescar} />}
    </div>
  );
}

interface Caja { x: number; y: number; width: number; height: number }

/**
 * A size in diagram units: the width of a task or call activity (#563), the height of a lane
 * (#596). It keeps a draft and writes it on blur or Enter, and only if it fits; an invalid draft
 * stays on screen with the reason and the diagram keeps its size. Escape, undo or a drag on the
 * canvas drop it.
 */
function CampoMedida({ id, etiqueta, valor, minimo, maximo, mensajes, aplicar, className }: {
  id: string;
  etiqueta: string;
  valor: number;
  minimo: number;
  maximo: number;
  mensajes: { vacio: string; numero: string; minimo: (n: number) => string; maximo: (n: number) => string };
  aplicar: (valor: number) => void;
  className?: string;
}): React.JSX.Element {
  const guardado = String(valor);
  const [borrador, setBorrador] = useState<string | null>(null);
  useEffect(() => setBorrador(null), [guardado]);
  const mostrado = borrador ?? guardado;
  const problema = problemaDeMedida(mostrado, minimo, maximo);
  const idError = `${id}-error`;
  const confirmar = (): void => {
    if (borrador === null || problemaDeMedida(borrador, minimo, maximo) !== null) return;
    setBorrador(null);
    if (Number(borrador) === valor) return;
    aplicar(Number(borrador));
  };
  return (
    <label className={className === undefined ? 'campo' : `campo ${className}`}>
      <span>{etiqueta}</span>
      <input
        type="text"
        inputMode="decimal"
        aria-label={etiqueta}
        aria-invalid={problema !== null}
        {...(problema === null ? {} : { 'aria-describedby': idError })}
        value={mostrado}
        onChange={(e) => setBorrador(e.target.value)}
        onBlur={confirmar}
        onKeyDown={(e) => {
          if (e.key === 'Enter') confirmar();
          if (e.key === 'Escape') setBorrador(null);
        }}
      />
      {problema !== null && (
        <small id={idError} className="error" role="alert">
          {problema === 'minimo' ? mensajes.minimo(minimo) : problema === 'maximo' ? mensajes.maximo(maximo) : mensajes[problema]}
        </small>
      )}
    </label>
  );
}

/** The width of a task or call activity (#563), in diagram units. */
function CampoAncho({ forma, ancho, refrescar }: {
  forma: ElementoLienzo & Caja;
  ancho: NonNullable<Servicios['ancho']>;
  refrescar: () => void;
}): React.JSX.Element {
  const S = useStrings();
  return (
    <CampoMedida
      id={`ancho-${forma.id}`}
      etiqueta={S.propiedades.ancho}
      valor={forma.width}
      minimo={ANCHO_MINIMO}
      maximo={ANCHO_MAXIMO}
      mensajes={S.propiedades.anchoProblemas}
      aplicar={(valor) => {
        ancho.fijar(forma, valor);
        refrescar();
      }}
    />
  );
}

/* ------------------------------------------------------------------ *
 * Lanes (#596): the size of a selected lane, and the lane list of a pool.
 * ------------------------------------------------------------------ */

/**
 * The lanes whose size the field sets: lanes of a horizontal pool without nested lanes. bpmn-js
 * moves only the lanes, not their elements, when a vertical lane changes width without
 * compensating its neighbour, so those keep the canvas handles only.
 */
const esCarrilConTamano = (el: ElementoLienzo): boolean => {
  const forma = el as unknown as Forma;
  return forma.type === 'bpmn:Lane' && !vertical(forma) && carrilesDe(forma).length === 0;
};

function CampoTamanoCarril({ carril, carriles, refrescar }: {
  carril: Forma;
  carriles: NonNullable<Servicios['carriles']>;
  refrescar: () => void;
}): React.JSX.Element {
  const S = useStrings();
  const minimo = tamanoMinimo(carril);
  // Above bpmn-js's own minimum the limit comes from the lane's elements, and the message says so.
  const P = S.carriles.medidaProblemas;
  const mensajes = minimo > TAMANO_MINIMO ? P : { ...P, minimo: P.minimoVacio };
  return (
    <CampoMedida
      id={`alto-${carril.id}`}
      className="carriles-modelar"
      etiqueta={S.carriles.alto}
      valor={carril.height}
      minimo={minimo}
      maximo={TAMANO_MAXIMO}
      mensajes={mensajes}
      aplicar={(valor) => {
        carriles.fijarTamano(carril, valor);
        refrescar();
      }}
    />
  );
}

/**
 * The lanes of a selected pool, or of the selected lane's pool (or parent lane), in drawing order
 * (design 07): each with its number, its name — edited in place —, how many elements it holds and
 * its size, and ↑ ↓ ✕. ✕ asks first when the lane holds elements; deleting follows bpmn-js (the
 * neighbours take its room and its elements stay in the pool). «+ Add a lane at the end» closes
 * the list. Every operation is one undo step. `app.css` hides the section outside Model.
 */
function ListaCarriles({ elemento, carriles, escritor, refrescar }: {
  elemento: ElementoLienzo;
  carriles: NonNullable<Servicios['carriles']>;
  escritor: Escritor;
  refrescar: () => void;
}): React.JSX.Element | null {
  const S = useStrings();
  const C = S.carriles;
  const forma = elemento as unknown as Forma;
  const contenedor = forma.type === 'bpmn:Lane' ? forma.parent : forma.type === 'bpmn:Participant' && isExpanded(forma as never) ? forma : undefined;
  const [borrando, setBorrando] = useState<Forma | null>(null);
  /** `${lane id}:${what}` to focus after the next render: a moved row is a new DOM position. */
  const [enfocar, setEnfocar] = useState<string | null>(null);
  const seccion = useRef<HTMLElement>(null);
  const dialogo = useRef<HTMLDialogElement>(null);
  const cancelarBorrado = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const d = dialogo.current;
    if (borrando === null || d === null || d.open) return;
    d.showModal();
    // The safe choice first: Enter right after the dialog opens must not delete the lane.
    cancelarBorrado.current?.focus();
  }, [borrando]);
  useEffect(() => {
    if (enfocar === null) return;
    setEnfocar(null);
    const [id, que] = enfocar.split(':') as [string, string];
    const botones = [...(seccion.current?.querySelectorAll<HTMLElement>('[data-carril]') ?? [])];
    const de = (accion: string): HTMLElement | undefined =>
      botones.find((b) => b.dataset['carril'] === id && b.dataset['accion'] === accion && !(b as HTMLButtonElement).disabled);
    // At the edge the arrow just pressed is disabled: the other one, then the name, keep the place.
    (de(que) ?? de(que === 'arriba' ? 'abajo' : 'arriba') ?? de('nombre') ?? seccion.current?.querySelector<HTMLElement>('.anadir'))?.focus();
  }, [enfocar]);
  if (contenedor === undefined) return null;

  const lista = carrilesDe(contenedor);
  const { tam } = lista[0] === undefined ? { tam: 'height' as const } : eje(lista[0]);
  const v = vertical(contenedor);
  const nombreContenedor = contenedor.type === 'bpmn:Lane'
    ? nombreCarril(contenedor)
    : String(contenedor.businessObject.get?.('name') ?? '').trim() || nombreDeTipo('bpmn:Participant');
  const cerrar = (): void => {
    dialogo.current?.close();
    setBorrando(null);
  };
  const borrar = (carril: Forma): void => {
    carriles.quitar(carril);
    setEnfocar('-:anadir');
    refrescar();
  };

  return (
    <section ref={seccion} className="grupo lista-carriles carriles-modelar" aria-label={C.lista(nombreContenedor)}>
      <div className="lista-carriles-cabecera">
        <h3>{C.titulo}</h3>
        <small>{C.pista}</small>
      </div>
      <ol>
        {lista.map((carril, i) => {
          const nombre = nombreCarril(carril);
          const actual = carril === forma;
          const mover = (direccion: 'arriba' | 'abajo'): void => {
            carriles.mover(carril, direccion);
            setEnfocar(`${carril.id}:${direccion}`);
            refrescar();
          };
          return (
            <li key={carril.id} className={actual ? 'actual' : undefined} aria-current={actual ? 'true' : undefined}>
              <span className="mono lista-carriles-num" aria-hidden="true">{i + 1}</span>
              <div className="lista-carriles-datos">
                <input
                  type="text"
                  aria-label={C.nombreDe(i + 1)}
                  placeholder={C.sinNombre(i + 1)}
                  value={String(carril.businessObject.get?.('name') ?? '')}
                  data-carril={carril.id}
                  data-accion="nombre"
                  onChange={(e) => {
                    escribirNombre(escritor, carril as unknown as ElementoLienzo, e.target.value);
                    refrescar();
                  }}
                />
                <small>{C.resumen(elementosDe(carril), v ? C.ancho : C.alto, Math.round(carril[tam]))}</small>
              </div>
              <button type="button" className="quitar" data-carril={carril.id} data-accion="arriba" disabled={i === 0}
                aria-label={v ? C.aLaIzquierda(nombre) : C.subir(nombre)} title={v ? C.aLaIzquierda(nombre) : C.subir(nombre)}
                onClick={() => mover('arriba')}>{v ? '←' : '↑'}</button>
              <button type="button" className="quitar" data-carril={carril.id} data-accion="abajo" disabled={i === lista.length - 1}
                aria-label={v ? C.aLaDerecha(nombre) : C.bajar(nombre)} title={v ? C.aLaDerecha(nombre) : C.bajar(nombre)}
                onClick={() => mover('abajo')}>{v ? '→' : '↓'}</button>
              <button type="button" className="quitar" data-carril={carril.id} data-accion="borrar"
                aria-label={C.borrar(nombre)} title={C.borrar(nombre)}
                onClick={() => {
                  if (elementosDe(carril) > 0) setBorrando(carril);
                  else borrar(carril);
                }}>{S.propiedades.cruz}</button>
            </li>
          );
        })}
      </ol>
      <button
        type="button"
        className="anadir"
        onClick={() => {
          const nuevo = carriles.insertar(contenedor, lista.length);
          setEnfocar(`${nuevo.id}:nombre`);
          refrescar();
        }}
      >
        {C.anadirAlFinal}
      </button>
      <small className="lista-carriles-ayuda">{C.ayuda}</small>

      {borrando !== null && (
        <dialog ref={dialogo} className="confirmar-reemplazo" aria-labelledby="carril-borrar-titulo" onCancel={(e) => { e.preventDefault(); cerrar(); }}>
          <form method="dialog" onSubmit={(e) => {
            e.preventDefault();
            const carril = borrando;
            cerrar();
            borrar(carril);
          }}>
            <h2 id="carril-borrar-titulo">{C.confirmarTitulo}</h2>
            <p>{C.confirmarTexto(nombreCarril(borrando), elementosDe(borrando))}</p>
            <div className="acciones">
              <button type="submit" className="boton primario">{C.confirmarBorrar}</button>
              <button ref={cancelarBorrado} type="button" className="boton" onClick={cerrar}>{S.app.cancelar}</button>
            </div>
          </form>
        </dialog>
      )}
    </section>
  );
}

/**
 * «None» plus the eight colours of `colores.ts` (#452), for one element or several. Shapes and
 * connections only: a process (its DI is the plane) has nothing to paint. A label paints the
 * element it belongs to.
 */
function Colores({ elementos, pintar, refrescar }: {
  elementos: ElementoLienzo[];
  pintar: (elementos: ElementoColoreable[], color: ColorId | null) => void;
  refrescar: () => void;
}): React.JSX.Element | null {
  const S = useStrings();
  const reales = [...new Set(elementos.map((el) =>
    (el.type === 'label' && el.labelTarget !== undefined ? el.labelTarget : el) as ElementoColoreable))].filter(pintable);
  if (reales.length === 0) return null;
  const actual = colorComun(reales);
  return (
    <div className="campo">
      <span>{S.propiedades.color}</span>
      <div className="colores" role="group" aria-label={S.propiedades.color}>
        {[{ id: null, fill: undefined, stroke: undefined }, ...COLORES].map((c) => (
          <button
            key={c.id ?? 'ninguno'}
            type="button"
            className={c.id === null ? 'color-muestra color-ninguno' : 'color-muestra'}
            aria-label={S.propiedades.colores[c.id ?? 'ninguno']}
            title={S.propiedades.colores[c.id ?? 'ninguno']}
            aria-pressed={actual === c.id}
            // Diagram colours, fixed hex that persist in the XML (`colores.ts`), not theme tokens.
            style={c.fill === undefined ? undefined : { background: c.fill, borderColor: c.stroke }}
            onClick={() => {
              pintar(reales, c.id);
              refrescar();
            }}
          />
        ))}
      </div>
    </div>
  );
}

function Documentacion({ elemento, escritor, refrescar }: PropsPestana): React.JSX.Element {
  const S = useStrings();
  const proceso = procesoRelacionado(elemento);
  const documentado = proceso ?? elemento;
  const responsabilidades = leerExtensiones(elemento, 'lila:Responsibility');

  return (
    <div className="campos">
      <label className="campo">
        <span>{proceso === undefined ? S.propiedades.descripcion : S.propiedades.descripcionProceso}</span>
        <textarea
          rows={5}
          value={leerDocumentacion(documentado)}
          placeholder={S.propiedades.descripcionPista}
          onChange={(e) => {
            escribirDocumentacion(escritor, documentado, e.target.value);
            refrescar();
          }}
        />
      </label>

      {proceso !== undefined && (
        <label className="campo">
          <span>{S.propiedades.versionProceso}</span>
          <input
            type="text"
            aria-label={S.propiedades.versionProceso}
            value={leerVersionTag(proceso)}
            placeholder={S.propiedades.versionPista}
            onChange={(e) => {
              escribirVersionTag(escritor, proceso, e.target.value);
              refrescar();
            }}
          />
        </label>
      )}

      <section className="grupo">
        <h3>{S.propiedades.responsabilidades}</h3>
        {responsabilidades.map((responsabilidad, i) => {
          // `type` es cadena libre en el esquema y no se valida al importar
          // (`docs/BPMN_EXTENSION.md` § 2): un archivo ajeno puede traer una responsabilidad sin
          // `type` o con uno que no es RACI. Enseñarla como «R» sería mentir sobre lo que dice el
          // archivo —y el XML seguiría diciendo otra cosa—, así que el valor real se añade como
          // opción propia, deshabilitada para que solo se pueda salir de ahí hacia un RACI.
          const tipo = responsabilidad.type ?? '';
          const esRaci = raci().some(([valor]) => valor === tipo);

          // El moddle no da una clave estable y el orden de la lista sí lo es: el índice vale.
          return (
            <div className="fila" key={i}>
              <select
                aria-label={S.propiedades.tipoResponsabilidad(i + 1)}
                value={tipo}
                onChange={(e) => {
                  editarExtension(escritor, elemento, responsabilidad, { type: e.target.value });
                  refrescar();
                }}
              >
                {!esRaci && (
                  <option value={tipo} disabled>
                    {tipo === '' ? S.propiedades.sinTipo : S.propiedades.noEsRaci(tipo)}
                  </option>
                )}
                {raci().map(([valor, etiqueta]) => (
                  <option key={valor} value={valor}>
                    {etiqueta}
                  </option>
                ))}
              </select>
              <input
                type="text"
                aria-label={S.propiedades.rol(i + 1)}
                placeholder={S.propiedades.rolPista}
                value={responsabilidad.roleRef ?? ''}
                onChange={(e) => {
                  editarExtension(escritor, elemento, responsabilidad, { roleRef: e.target.value });
                  refrescar();
                }}
              />
              <button
                type="button"
                className="quitar"
                title={S.propiedades.quitarResponsabilidad}
                aria-label={S.propiedades.quitarResponsabilidadN(i + 1)}
                onClick={() => {
                  quitarExtension(escritor, elemento, responsabilidad);
                  refrescar();
                }}
              >
                {S.propiedades.cruz}
              </button>
            </div>
          );
        })}
        <button
          type="button"
          className="anadir"
          onClick={() => {
            anadirExtension(escritor, elemento, 'lila:Responsibility', { type: 'R', roleRef: '' });
            refrescar();
          }}
        >
          {S.propiedades.anadirResponsabilidad}
        </button>
      </section>

      {referencias().map(([tipo, etiqueta, ayuda]) => (
        <ListaDeReferencias
          key={tipo}
          tipo={tipo}
          etiqueta={etiqueta}
          ayuda={ayuda}
          elemento={elemento}
          escritor={escritor}
          refrescar={refrescar}
        />
      ))}
    </div>
  );
}

function ListaDeReferencias({
  tipo,
  etiqueta,
  ayuda,
  elemento,
  escritor,
  refrescar,
}: PropsPestana & { tipo: string; etiqueta: string; ayuda: string }): React.JSX.Element {
  const S = useStrings();
  const referencias = leerExtensiones(elemento, tipo);

  return (
    <section className="grupo">
      <h3>{etiqueta}</h3>
      {referencias.map((referencia, i) => (
        <div className="fila" key={i}>
          <input
            type="text"
            aria-label={S.propiedades.referenciaN(etiqueta, i + 1)}
            placeholder={ayuda}
            value={referencia.ref ?? ''}
            onChange={(e) => {
              editarExtension(escritor, elemento, referencia, { ref: e.target.value });
              refrescar();
            }}
          />
          <button
            type="button"
            className="quitar"
            title={S.propiedades.quitarDe(etiqueta)}
            aria-label={S.propiedades.quitarDeN(etiqueta, i + 1)}
            onClick={() => {
              quitarExtension(escritor, elemento, referencia);
              refrescar();
            }}
          >
            {S.propiedades.cruz}
          </button>
        </div>
      ))}
      <button
        type="button"
        className="anadir"
        aria-label={S.propiedades.anadirA(etiqueta)}
        onClick={() => {
          anadirExtension(escritor, elemento, tipo, { ref: '' });
          refrescar();
        }}
      >
        {S.propiedades.anadir}
      </button>
    </section>
  );
}
