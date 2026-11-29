/**
 * IR del proceso: la representación intermedia que consume el motor.
 *
 * Este archivo es `core/`: no importa nada (ni zod, ni bpmn-moddle, ni `node:*`, ni React).
 * El validador es manual y sin dependencias a propósito; el esquema zod del IR, si hace falta,
 * vive fuera de `core/`.
 *
 * Reglas fijas: el `id` BPMN es la única clave (nunca el nombre) y todos los tiempos van en
 * segundos. Ver `docs/SEMANTICS.md` y `LILA_MODELER_ESTRUCTURA.md` § 6.
 */

import { coreMessages, type Locale } from './messages/index.js';

/** Tipos de nodo del perfil soportado. Toda variante de tarea se aplana a `task`. */
export type NodeType =
  | 'start'
  | 'end'
  | 'terminate'
  | 'task'
  | 'xor'
  | 'or'
  | 'and'
  | 'timer'
  /** None or message `bpmn:intermediateThrowEvent`: a no-op milestone that only counts (R-THR-1). */
  | 'throw'
  /** Exclusive `bpmn:eventBasedGateway`: it arms its branch events and the first one wins (R-EVG-1). */
  | 'eventGateway'
  /**
   * Interrupting error `bpmn:boundaryEvent` on a task or an embedded sub-process (ADR-033 § 5): a
   * share of the host's completions leaves through it (R-ERR-1…5). Like a boundary timer it has
   * `attachedTo` and no `incoming`.
   */
  | 'errorBoundary';

/** Nodo del proceso, keyed por su `id` BPMN en `ProcessIR.nodes`. */
export interface Node {
  type: NodeType;
  name: string;
  /** Carril (pool/lane) al que pertenece, si el diagrama lo declara. */
  lane?: string;
  /** Id del `bpmn:subProcess` embebido del que proviene, tras aplanar (R-PLAN-1). */
  subprocessId?: string;
  /**
   * Solo en un `timer` que nació de un boundary event: id de la tarea a la que está adjunto
   * (R-BND-1). El nodo no tiene `incoming`: lo arma el host, no un flujo.
   *
   * ADR-033: also on an `errorBoundary`, and the host may be an embedded sub-process, whose id is
   * then a key of `ProcessIR.subprocesses` instead of a node (R-BND-15, R-ERR-1).
   */
  attachedTo?: string;
  /**
   * Solo junto a `attachedTo`: `false` en un borde **no interruptor** (`cancelActivity="false"`,
   * R-BND-10). Ausente es interruptor, que es el valor por omisión de `cancelActivity` en BPMN.
   */
  interrupting?: boolean;
  /**
   * Only on a `task` with a standard loop marker (ADR-033 § 3, R-LOOP-1…6): the scenario's
   * `loop` decides how many iterations run. `maximum` is the `loopMaximum` cap, present only when
   * the raw literal is a decimal integer ≥ 1; absent means no cap.
   */
  loop?: { maximum?: number };
  /**
   * Only on a `task` with a multi-instance marker (ADR-033 § 4, R-MI-1…6). `sequential` is the raw
   * `isSequential` literal read as an `xsd:boolean`; `cardinality` is the `loopCardinality` body
   * when, trimmed, it is a decimal integer literal (`0` included), and absent otherwise. Absent on
   * every other node, so an IR without the marker keeps its exact shape.
   */
  multiInstance?: MultiInstance;
  /** Ids de los flujos entrantes, en orden de aparición. */
  incoming: string[];
  /** Ids de los flujos salientes, en orden de aparición. */
  outgoing: string[];
}

/** Multi-instance marker of a task or call activity (ADR-033 § 4). */
export interface MultiInstance {
  /** `true`: instance `k + 1` starts when `k` completes (R-MI-3); `false`: all at once (R-MI-2). */
  sequential: boolean;
  /** Numeric `loopCardinality`, used when the scenario declares no `instances` (R-MI-1). */
  cardinality?: number;
}

/** Sequence flow, keyed por su `id` BPMN en `ProcessIR.flows`. */
export interface Flow {
  /** Id del nodo origen. */
  from: string;
  /** Id del nodo destino. */
  to: string;
  name: string;
  /** `true` si es el flujo por defecto del gateway origen. */
  isDefault: boolean;
}

/**
 * Un aviso que `bpmn-moddle` emitió al leer el XML (`fromXML().warnings`), tal cual —
 * `parseBpmn` no los clasifica ni descarta, solo los conserva (LILA-185/#198). `validate(ir)`
 * es quien decide si cada uno implica un elemento descartado del grafo (`E-PARSE-INCOMPLETO`)
 * o es inofensivo (`W-PARSE`); ver `docs/SEMANTICS.md` § 3 y § 17.
 */
export interface SourceWarning {
  /** Texto de moddle, en una sola línea (sin los saltos de línea que trae "unparsable content"). */
  message: string;
  /** Id del elemento afectado, cuando moddle lo identifica o se puede extraer del mensaje. */
  elementId?: string;
  /** Propiedad de moddle-xml en la referencia rota (p. ej. `bpmn:sourceRef`), si el aviso es de ese tipo. */
  property?: string;
  /**
   * Id del `bpmn:process` donde ocurrió el aviso. Los avisos son del archivo entero y el IR es de
   * **un** proceso: si este id no es el del proceso simulado, lo que se perdió no estaba en su
   * grafo (R-NOSOP-6). Ausente cuando el aviso cae fuera de todo `bpmn:process` (elementos de
   * raíz, capa de diagrama), que tampoco es grafo. Un aviso que no dice dónde ocurrió se
   * atribuye al proceso simulado: fallo cerrado, mejor abortar que dar por bueno un grafo roto.
   */
  processId?: string;
}

/** Procedencia del modelo: quién lo exportó y con qué ids venía. */
export interface IrSource {
  exporter: string;
  exporterVersion: string;
  /**
   * Ids originales del `.bpmn` por id del IR, para los casos en que el id se reescribe
   * (aplanado de subprocesos, desambiguación). Identidad cuando no se reescribió nada.
   */
  originalIds: Record<string, string>;
  /** Avisos de `bpmn-moddle` al leer el XML, en el orden en que los devolvió `fromXML`. */
  warnings: SourceWarning[];
  /**
   * R-PLAN-6: `qualified id -> id in the called model` for the copies of an expanded call activity
   * that were qualified (`<callActivityId>__<id>`). Absent when none was.
   */
  qualifiedIds?: Record<string, string>;
  /** R-PLAN-6: `call activity id -> called process id`, for each call activity expanded. */
  calls?: Record<string, string>;
}

/**
 * ADR-033 § 6: an embedded sub-process after flattening, as the engine needs it to open and close
 * its instances (R-BND-15). The flows are listed in IR order.
 */
export interface SubprocessIR {
  /** The enclosing embedded sub-process, when it is nested. */
  parent?: string;
  /** Flows from a node outside the sub-process to a node inside it. */
  entryFlows: string[];
  /** Flows from a node inside the sub-process to a node outside it. */
  exitFlows: string[];
}

/** Proceso completo. `nodes` y `flows` comparten el espacio de ids de BPMN. */
export interface ProcessIR {
  id: string;
  name: string;
  nodes: Record<string, Node>;
  flows: Record<string, Flow>;
  /**
   * ADR-033 § 6: every embedded sub-process of the process, by id. Written only when a boundary
   * event (timer or error) is attached to a sub-process; absent in every other IR, which stays as
   * it was.
   */
  subprocesses?: Record<string, SubprocessIR>;
  source: IrSource;
}

/** Códigos de error de validación (secciones 3 y 17 de `docs/SEMANTICS.md`). */
export type IrProblemCode =
  | 'E-NOSOP'
  | 'E-PARSE-INCOMPLETO'
  | 'E-FLUJO-COLGANTE'
  | 'E-ID-DUPLICADO'
  | 'E-REF-INEXISTENTE'
  | 'E-GATEWAY-SIN-ARISTAS'
  | 'E-INALCANZABLE'
  | 'E-SIN-START'
  | 'E-SIN-END'
  | 'E-LLAMADA';

/** Un problema estructural del IR, siempre atribuido a un id. */
export interface IrProblem {
  code: IrProblemCode;
  /** Id del nodo o flujo que lo provoca. */
  id: string;
  message: string;
}

/**
 * Valida la estructura del IR: flujos colgantes, ids duplicados entre nodos y flujos, y
 * referencias `incoming`/`outgoing` a flujos inexistentes.
 *
 * Devuelve la lista completa en una pasada, en orden de aparición (R-NOSOP-3). Un IR sin
 * problemas devuelve `[]`.
 *
 * El resto del catálogo (`E-NOSOP`, `E-GATEWAY-SIN-ARISTAS`, `E-INALCANZABLE`, `E-SIN-START`,
 * `E-SIN-END`) lo añade `bpmn/validate.ts`, que reutiliza esta función: vive fuera de `core/`
 * porque necesita los elementos no soportados que descartó el parser y que el IR ya no tiene.
 *
 * `locale` elige el idioma de los `message`; los `code` y los `id` no dependen del idioma.
 */
export function validateIr(ir: ProcessIR, locale: Locale = 'en'): IrProblem[] {
  const problems: IrProblem[] = [];
  const M = coreMessages(locale).codes;

  for (const id of Object.keys(ir.nodes)) {
    if (Object.prototype.hasOwnProperty.call(ir.flows, id)) {
      problems.push({
        code: 'E-ID-DUPLICADO',
        id,
        message: M['E-ID-DUPLICADO'](id),
      });
    }
  }

  for (const [id, node] of Object.entries(ir.nodes)) {
    for (const flowId of node.incoming) {
      if (!Object.prototype.hasOwnProperty.call(ir.flows, flowId)) {
        problems.push({
          code: 'E-REF-INEXISTENTE',
          id,
          message: M['E-REF-INEXISTENTE/entrante'](id, flowId),
        });
      }
    }
    for (const flowId of node.outgoing) {
      if (!Object.prototype.hasOwnProperty.call(ir.flows, flowId)) {
        problems.push({
          code: 'E-REF-INEXISTENTE',
          id,
          message: M['E-REF-INEXISTENTE/saliente'](id, flowId),
        });
      }
    }
  }

  for (const [id, flow] of Object.entries(ir.flows)) {
    if (!Object.prototype.hasOwnProperty.call(ir.nodes, flow.from)) {
      problems.push({
        code: 'E-FLUJO-COLGANTE',
        id,
        message: M['E-FLUJO-COLGANTE/origen'](id, flow.from),
      });
    }
    if (!Object.prototype.hasOwnProperty.call(ir.nodes, flow.to)) {
      problems.push({
        code: 'E-FLUJO-COLGANTE',
        id,
        message: M['E-FLUJO-COLGANTE/destino'](id, flow.to),
      });
    }
  }

  return problems;
}
