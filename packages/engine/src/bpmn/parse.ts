/**
 * `parseBpmn`: XML de BPMN 2.0 -> `ProcessIR`.
 *
 * Vive fuera de `core/`, así que sí puede importar `bpmn-moddle`. A cambio, no lee disco ni
 * red: recibe el XML ya leído como cadena (quien abre el archivo es la CLI). Funciona en Node
 * puro: bpmn-moddle usa `saxen`, no `DOMParser` ni `window`.
 *
 * Reglas: el `id` BPMN es la única clave (nunca el nombre), el perfil soportado es el de
 * `docs/SEMANTICS.md` sección 2 y el aplanado de subprocesos y call activities es su sección 4.
 */
import { expandCallActivities, type CallProblem } from './expand-calls.js';
import { BpmnModdle, type ModdleElement, type ModdleWarning } from 'bpmn-moddle';
import lila from './lila.moddle.json' with { type: 'json' };
import { newId, sanitizeXmlIds } from './ids.js';
import type { Flow, MultiInstance, Node, NodeType, ProcessIR, SourceWarning, SubprocessIR } from '../core/ir.js';
import type { ConstructionId } from '../messages/constructions.js';

/** Toda variante de tarea se aplana a `task` (R-PERF-1); la call activity también (R-PLAN-4). */
const TASK_TYPES = new Set([
  'bpmn:Task',
  'bpmn:UserTask',
  'bpmn:ServiceTask',
  'bpmn:ManualTask',
  'bpmn:ScriptTask',
  'bpmn:BusinessRuleTask',
  'bpmn:SendTask',
  'bpmn:ReceiveTask',
  'bpmn:CallActivity',
]);

const GATEWAY_TYPES: Record<string, NodeType> = {
  'bpmn:ExclusiveGateway': 'xor',
  'bpmn:InclusiveGateway': 'or',
  'bpmn:ParallelGateway': 'and',
  // Only reached by an event-based gateway that `eventGatewayProfile` already let in (R-EVG-1);
  // any other one is `E-NOSOP` with construction `eventBasedGateway` and never gets a node type.
  'bpmn:EventBasedGateway': 'eventGateway',
};

/** Branch triggers R-EVG-1 admits after an event-based gateway: a delay each (R-EVG-2). */
const BRANCH_EVENT_DEFINITIONS: ReadonlySet<string> = new Set([
  'bpmn:TimerEventDefinition',
  'bpmn:MessageEventDefinition',
]);

/** Definiciones inline y referencias a definiciones globales, ambas vías válidas de BPMN. */
function eventDefinitionsOf(el: ModdleElement): readonly ModdleElement[] {
  return [...(el.eventDefinitions ?? []), ...(el.eventDefinitionRef ?? [])];
}

function hasEventDefinition(el: ModdleElement, type: string): boolean {
  return eventDefinitionsOf(el).some((definition) => definition.$type === type);
}

/**
 * Fila del catálogo cerrado de `docs/SEMANTICS.md` R-NOSOP-2. Desde LILA-211 es un **id**
 * neutro; el texto que se enseña sale de `messages(locale).constructions`.
 */
export type UnsupportedConstruction = ConstructionId;

const EVENT_DEFINITION_CONSTRUCTIONS: Record<string, UnsupportedConstruction> = {
  'bpmn:MessageEventDefinition': 'messageEvent',
  'bpmn:SignalEventDefinition': 'signalEvent',
  'bpmn:LinkEventDefinition': 'linkEvent',
  'bpmn:ErrorEventDefinition': 'errorEvent',
  'bpmn:EscalationEventDefinition': 'escalationEvent',
  'bpmn:CompensateEventDefinition': 'compensationEvent',
  'bpmn:ConditionalEventDefinition': 'conditionalEvent',
  'bpmn:CancelEventDefinition': 'cancelEvent',
};

const TYPE_CONSTRUCTIONS: Record<string, UnsupportedConstruction> = {
  'bpmn:EventBasedGateway': 'eventBasedGateway',
  'bpmn:ComplexGateway': 'complexGateway',
  'bpmn:Transaction': 'transactionSubProcess',
  'bpmn:AdHocSubProcess': 'adHocSubProcess',
  'bpmn:ChoreographyTask': 'choreographyDiagram',
  'bpmn:Choreography': 'choreographyDiagram',
  'bpmn:GlobalChoreographyTask': 'choreographyDiagram',
  'bpmn:Conversation': 'conversationDiagram',
  'bpmn:CallConversation': 'conversationDiagram',
  'bpmn:SubConversation': 'conversationDiagram',
};

const NO_OUTGOING: ReadonlySet<ModdleElement> = new Set();

/**
 * Literales que BPMN admite en un `xsd:boolean` (su léxico) y el valor que pide cada uno.
 * Cualquier otro literal deja al elemento fuera del perfil, con el mismo `E-NOSOP` de siempre:
 * no hay forma de saber qué quería el modelador.
 *
 * ponytail: el valor hay que leerlo **en bruto** del texto del XML (`rawAttributeLiterals`)
 * porque bpmn-moddle colapsa los `xsd:boolean` con `s === 'true'`, así que `"1"` (que en BPMN
 * es verdadero), `"TRUE"`, `""` y cualquier errata llegan al árbol ya convertidos en `false`,
 * indistinguibles del `"false"` canónico. Un Map, no un objeto: así `cancelActivity="constructor"`
 * no hereda nada del prototipo.
 */
const XSD_BOOLEAN = new Map<string, boolean>([
  ['true', true],
  ['1', true],
  ['false', false],
  ['0', false],
]);

const NO_RAW_LITERALS: ReadonlyMap<string, string> = new Map();

/**
 * An `xsd:boolean` literal as BPMN reads it (`true`/`1`, `false`/`0`), `undefined` for any other.
 * The outline reader (`bpmnToOutline`) reads `cancelActivity` and `instantiate` with it, by the
 * same rule as the simulator (#645).
 */
export function xsdBoolean(raw: string): boolean | undefined {
  return XSD_BOOLEAN.get(raw);
}

/**
 * What deciding the profile of one element needs from the container around it, gathered once per
 * `walk`: which elements have an outgoing flow and their incoming counts, the raw `xsd:boolean`
 * literals read from the XML text, and the elements a supported event-based gateway brings into
 * the profile (R-EVG-1).
 */
interface ProfileContext {
  hasOutgoing: ReadonlySet<ModdleElement>;
  /** Counts actual sequence-flow targets, independently of optional XML `incoming` children. */
  inDegree: ReadonlyMap<ModdleElement, number>;
  /** `id del boundary -> literal en bruto de `cancelActivity``. */
  rawCancel: ReadonlyMap<string, string>;
  /** `id del event gateway -> literal en bruto de `instantiate``. */
  rawInstantiate: ReadonlyMap<string, string>;
  /** R-EVG-1: the supported event-based gateways and the branch catch events they arm. */
  inProfile: ReadonlySet<ModdleElement>;
  /** ADR-033 § 4: `activity id -> raw isSequential literal` of its multi-instance marker. */
  rawSequential: ReadonlyMap<string, string>;
}

const NO_CONTEXT: ProfileContext = {
  hasOutgoing: NO_OUTGOING,
  inDegree: new Map(),
  rawCancel: NO_RAW_LITERALS,
  rawInstantiate: NO_RAW_LITERALS,
  inProfile: new Set(),
  rawSequential: NO_RAW_LITERALS,
};

/**
 * ¿El borde interrumpe? `undefined` si `cancelActivity` trae un literal fuera de
 * `XSD_BOOLEAN`. Si el XML no declara el atributo manda el default de BPMN (interrumpe),
 * que es justo lo que da moddle.
 */
function interruptingOf(
  el: ModdleElement,
  rawCancel: ReadonlyMap<string, string>,
): boolean | undefined {
  const raw = rawCancel.get(el.id);
  return raw === undefined ? el.cancelActivity !== false : XSD_BOOLEAN.get(raw);
}

/**
 * Host of a boundary event **in the profile** (R-BND-1, R-BND-10) and whether it is a timer or an
 * error boundary, or `undefined` if the boundary stays out: it is neither a timer nor an error
 * event, it has more than one trigger, it hangs from something other than a supported task or an
 * embedded sub-process in the profile, it has an incoming flow, or it has no outgoing flow to
 * continue the token through.
 *
 * Interrumpir o no da igual aquí: las dos formas entran al perfil y se distinguen con
 * `node.interrupting`. El `"false"` (o `"0"`) explícito es el borde no interruptor y su ausencia
 * —como `"true"` o `"1"`— el interruptor; lo que sí deja al borde fuera es un `cancelActivity`
 * con cualquier otro literal (R-BND-10).
 *
 * ADR-033 § 5 and § 6: the host may also be an embedded sub-process in the profile, and an
 * interrupting boundary with one `errorEventDefinition` enters too (`errorRef` is not read). A
 * non-interrupting error boundary stays out. Whether a sub-process host has the entry and exit
 * flows it needs is only known after flattening (`subprocessPassages`).
 */
function boundaryHost(
  el: ModdleElement,
  ctx: ProfileContext = NO_CONTEXT,
): { host: ModdleElement; kind: 'timer' | 'error' } | undefined {
  const definitions = eventDefinitionsOf(el);
  const host = el.attachedToRef;
  const definition = definitions[0]?.$type;
  const kind =
    definition === 'bpmn:TimerEventDefinition' ? 'timer' : definition === 'bpmn:ErrorEventDefinition' ? 'error' : undefined;
  const interrupting = interruptingOf(el, ctx.rawCancel);
  if (
    el.parallelMultiple === true ||
    definitions.length !== 1 ||
    kind === undefined ||
    host === undefined ||
    !(TASK_TYPES.has(host.$type) || host.$type === 'bpmn:SubProcess') ||
    unsupportedConstruction(host, ctx) !== undefined ||
    !ctx.hasOutgoing.has(el) ||
    // R-BND-1/R-BND-10: only the host may activate a boundary, never an incoming flow.
    (ctx.inDegree.get(el) ?? 0) !== 0 ||
    interrupting === undefined ||
    // ADR-033 § 5: only an interrupting error boundary is in the profile.
    (kind === 'error' && !interrupting)
  ) {
    return undefined;
  }
  return { host, kind };
}

/**
 * R-EVG-1: is `el` a branch catch event an event-based gateway may arm? An
 * `intermediateCatchEvent` with exactly one trigger, timer or message, exactly one incoming flow
 * (the gateway's) and exactly one outgoing flow to continue through.
 *
 * The single incoming flow is what keeps the event a branch and nothing else: reachable only
 * through its gateway, so no token can ever enter it as a plain timer and a message event never
 * enters the profile on its own (§3).
 */
function isBranchCatchEvent(
  el: ModdleElement,
  inDegree: ReadonlyMap<ModdleElement, number>,
  outDegree: ReadonlyMap<ModdleElement, number>,
): boolean {
  const definitions = eventDefinitionsOf(el);
  return (
    el.$type === 'bpmn:IntermediateCatchEvent' &&
    el.parallelMultiple !== true &&
    definitions.length === 1 &&
    BRANCH_EVENT_DEFINITIONS.has(definitions[0]!.$type) &&
    inDegree.get(el) === 1 &&
    outDegree.get(el) === 1
  );
}

/**
 * R-EVG-1: the `bpmn:eventBasedGateway`s of this container that enter the profile, with the
 * branch events they arm. A gateway enters only if it is exclusive (`eventGatewayType` absent or
 * `"Exclusive"`), does not instantiate the process (`instantiate` absent, `"false"` or `"0"`) and
 * **every** one of its outgoing flows goes to a branch catch event (`isBranchCatchEvent`).
 *
 * All-or-nothing on purpose: a gateway with one task among its branches stays `E-NOSOP` whole
 * (§3), instead of simulating half of it. `instantiate` is read from the raw XML literal for the
 * same reason as `cancelActivity` (see `XSD_BOOLEAN`): moddle collapses `"1"`, which means
 * *true*, into `false`.
 *
 * R-MSG-3 adds the intermediate message catch events that stand on their own: one incoming and one
 * outgoing flow, and no event-based gateway in front of them.
 */
function eventGatewayProfile(
  container: ModdleElement,
  targets: ReadonlyMap<ModdleElement, ModdleElement[]>,
  inDegree: ReadonlyMap<ModdleElement, number>,
  outDegree: ReadonlyMap<ModdleElement, number>,
  rawInstantiate: ReadonlyMap<string, string>,
): Set<ModdleElement> {
  const inProfile = new Set<ModdleElement>();
  for (const el of container.flowElements ?? []) {
    if (el.$type !== 'bpmn:EventBasedGateway') continue;
    const raw = rawInstantiate.get(el.id);
    const instantiate = raw === undefined ? el.instantiate === true : XSD_BOOLEAN.get(raw);
    const branches = targets.get(el) ?? [];
    if (
      instantiate !== false ||
      (el.eventGatewayType !== undefined && el.eventGatewayType !== 'Exclusive') ||
      branches.length === 0 ||
      !branches.every((branch) => isBranchCatchEvent(branch, inDegree, outDegree))
    ) {
      continue;
    }
    inProfile.add(el);
    for (const branch of branches) inProfile.add(branch);
  }
  // R-MSG-3: an intermediate message catch event on its own, with one incoming and one outgoing
  // flow, is a wait of its own time, like the message branch of R-EVG-2. A catch event an
  // event-based gateway points to is left to R-EVG-1, so a gateway outside the profile keeps its
  // branches out with it.
  const armedByGateway = new Set<ModdleElement>();
  for (const el of container.flowElements ?? []) {
    if (el.$type === 'bpmn:EventBasedGateway') for (const t of targets.get(el) ?? []) armedByGateway.add(t);
  }
  for (const el of container.flowElements ?? []) {
    if (
      !armedByGateway.has(el) &&
      isBranchCatchEvent(el, inDegree, outDegree) &&
      eventDefinitionsOf(el)[0]!.$type === 'bpmn:MessageEventDefinition'
    ) {
      inProfile.add(el);
    }
  }
  return inProfile;
}

/**
 * Devuelve la primera construcción no soportada del elemento siguiendo el orden del catálogo.
 * R-NOSOP-3 exige un solo error por elemento: boundary y throw describen al evento completo;
 * después, los disparadores concretos ganan a los diagnósticos genéricos de start/end.
 */
function unsupportedConstruction(
  el: ModdleElement,
  ctx: ProfileContext = NO_CONTEXT,
): UnsupportedConstruction | undefined {
  // R-EVG-1: a supported event-based gateway and the branch events it arms are already in the
  // profile, so neither the `eventBasedGateway` row nor the `messageEvent` one applies to them.
  if (ctx.inProfile.has(el)) return undefined;
  if (el.$type === 'bpmn:BoundaryEvent') {
    return boundaryHost(el, ctx) === undefined ? 'boundaryEvent' : undefined;
  }
  if (el.$type === 'bpmn:IntermediateThrowEvent') {
    return isThrowInProfile(el) ? undefined : 'intermediateThrowEvent';
  }

  const definitions = eventDefinitionsOf(el);
  if (el.parallelMultiple === true || definitions.length > 1) {
    return 'multipleTriggerEvent';
  }
  // R-MSG-1/R-MSG-2: a message start is a case generator like a none start and a message end
  // consumes the token like a none end; the message itself is not simulated.
  const messageStartOrEnd =
    (el.$type === 'bpmn:StartEvent' || el.$type === 'bpmn:EndEvent') &&
    definitions[0]?.$type === 'bpmn:MessageEventDefinition';
  for (const definition of definitions) {
    if (messageStartOrEnd) break;
    const construction = EVENT_DEFINITION_CONSTRUCTIONS[definition.$type];
    if (construction !== undefined) return construction;
  }

  const byType = TYPE_CONSTRUCTIONS[el.$type];
  if (byType !== undefined) return byType;

  // ADR-033 § 4: a task or call activity simulates its multi-instance marker (R-MI-1…6); on a
  // sub-process, or with an `isSequential` outside `xsd:boolean`, it stays out of the profile.
  if (
    el.loopCharacteristics?.$type === 'bpmn:MultiInstanceLoopCharacteristics' &&
    multiInstanceOf(el, ctx.rawSequential) === undefined
  ) {
    return 'multiInstanceMarker';
  }
  // ADR-033 § 3: a task or call activity simulates its standard loop marker (R-LOOP-1); on an
  // embedded sub-process the marker stays out of the profile.
  if (el.loopCharacteristics?.$type === 'bpmn:StandardLoopCharacteristics' && !TASK_TYPES.has(el.$type)) {
    return 'loopMarker';
  }
  if (el.$type === 'bpmn:SubProcess' && el.triggeredByEvent === true) {
    return 'eventSubProcess';
  }
  if (el.startQuantity !== undefined && el.startQuantity !== 1) {
    return 'startQuantity';
  }
  if (el.completionQuantity !== undefined && el.completionQuantity !== 1) {
    return 'completionQuantity';
  }
  if (
    el.$type === 'bpmn:EndEvent' &&
    definitions.length > 0 &&
    !messageStartOrEnd &&
    !hasEventDefinition(el, 'bpmn:TerminateEventDefinition')
  ) {
    return 'endEventTrigger';
  }
  if (
    el.$type === 'bpmn:StartEvent' &&
    definitions.length > 0 &&
    !messageStartOrEnd &&
    !hasEventDefinition(el, 'bpmn:TimerEventDefinition')
  ) {
    return 'startEventTrigger';
  }
  return undefined;
}

/**
 * R-THR-1: an intermediate throw event enters the profile with no trigger (none) or with exactly
 * one message trigger. Any other trigger (signal, escalation, link, compensation…), or several of
 * them, keeps it out with construction `intermediateThrowEvent` (§3).
 */
function isThrowInProfile(el: ModdleElement): boolean {
  const definitions = eventDefinitionsOf(el);
  return (
    definitions.length === 0 ||
    (definitions.length === 1 && definitions[0]!.$type === 'bpmn:MessageEventDefinition')
  );
}

/**
 * ADR-033 § 4: the multi-instance marker of a task or call activity, or `undefined` when the
 * element has none or the marker keeps it out of the profile: on any other element (a sub-process
 * stays `E-NOSOP` `multiInstanceMarker`), or with an `isSequential` literal outside `xsd:boolean`.
 * `isSequential` is read from the raw XML literal like `cancelActivity` (see `XSD_BOOLEAN`), since
 * moddle collapses `"1"` into `false`. `cardinality` is the `loopCardinality` body only when,
 * trimmed, it is a decimal integer literal (`0` included); a sign, an expression or an empty
 * body leaves it absent. `completionCondition`, data inputs and outputs and `behavior` are ignored.
 */
function multiInstanceOf(
  el: ModdleElement,
  rawSequential: ReadonlyMap<string, string>,
): MultiInstance | undefined {
  const marker = el.loopCharacteristics;
  if (marker?.$type !== 'bpmn:MultiInstanceLoopCharacteristics' || !TASK_TYPES.has(el.$type)) {
    return undefined;
  }
  const raw = rawSequential.get(el.id);
  const sequential = raw === undefined ? marker.isSequential === true : XSD_BOOLEAN.get(raw);
  if (sequential === undefined) return undefined;
  const body = marker.loopCardinality?.body?.trim();
  return body !== undefined && /^\d+$/.test(body)
    ? { sequential, cardinality: Number(body) }
    : { sequential };
}

/** Tipo del IR para un elemento moddle, o `undefined` si está fuera del perfil soportado. */
function nodeTypeOf(el: ModdleElement): NodeType | undefined {
  if (TASK_TYPES.has(el.$type)) return 'task';

  const gateway = GATEWAY_TYPES[el.$type];
  if (gateway !== undefined) return gateway;

  switch (el.$type) {
    case 'bpmn:StartEvent':
      return 'start';
    case 'bpmn:EndEvent':
      return hasEventDefinition(el, 'bpmn:TerminateEventDefinition') ? 'terminate' : 'end';
    // R-THR-1: only a none or message throw gets here (`isThrowInProfile`); a no-op milestone.
    case 'bpmn:IntermediateThrowEvent':
      return 'throw';
    // R-EVG-2: a branch event of an event-based gateway is a delay too, message or timer alike;
    // a message trigger gets here only as the branch of a supported gateway (R-EVG-1) or as a
    // catch event on its own with one incoming and one outgoing flow (R-MSG-3).
    case 'bpmn:IntermediateCatchEvent':
      return eventDefinitionsOf(el).some((definition) =>
        BRANCH_EVENT_DEFINITIONS.has(definition.$type),
      )
        ? 'timer'
        : undefined;
    // Solo llega aquí el boundary que ya pasó por `boundaryHost` (R-BND-1): es un retardo
    // más, con la diferencia de que su token lo arma el host en vez de un flujo entrante.
    // ADR-033 § 5: the error boundary that passed it is its own node type.
    case 'bpmn:BoundaryEvent':
      return hasEventDefinition(el, 'bpmn:ErrorEventDefinition') ? 'errorBoundary' : 'timer';
    default:
      return undefined;
  }
}

/**
 * Elemento del XML que quedó fuera del IR por no estar en el perfil soportado
 * (`docs/SEMANTICS.md` § 2). El parser solo devuelve el dato en bruto: componer el mensaje
 * `E-NOSOP` con el catálogo de la sección 3 es LILA-021.
 */
export interface UnsupportedElement {
  id: string;
  /** Nombre calificado BPMN tal como lo reporta moddle, p. ej. `bpmn:BoundaryEvent`. */
  qname: string;
  /** Nombre visible, o cadena vacía si el elemento no lo declara. */
  name: string;
  /** Fila exacta de R-NOSOP-2 que hizo que el elemento quedara fuera del perfil. */
  construction?: UnsupportedConstruction;
}

/**
 * What flattening drops of an embedded sub-process (R-PLAN-1): its name, its lane and the
 * sub-process that contains it. The IR only keeps `Node.subprocessId`; the process document
 * (#454) needs the rest to give the sub-process its own section.
 */
export interface SubprocessInfo {
  name: string;
  lane?: string;
  /** Id of the enclosing sub-process, when it is nested. */
  parent?: string;
}

/** Un `bpmn:subProcess` embebido: solo existe hasta que se aplana (R-PLAN-1). */
interface SubprocessBox {
  id: string;
  startIds: string[];
  endIds: string[];
}

interface Collector {
  nodes: Record<string, Node>;
  flows: Record<string, Flow>;
  originalIds: Record<string, string>;
  /**
   * `id sanitizado -> id original`, para los ids del documento que no eran NCName válido
   * (p. ej. los que puede emitir Bizagi) y ya se reescribieron en el texto del XML por
   * `sanitizeXmlIds` antes de llegar aquí — `el.id` de moddle ya es el id sanitizado. Sirve
   * solo para poblar `source.originalIds` con el id que traía el archivo.
   */
  sanitizedToOriginal: Map<string, string>;
  /** Ids ya ocupados: nodos, flujos y subprocesos comparten el espacio de ids. */
  used: Set<string>;
  /** Id final de cada elemento moddle, que solo difiere del suyo si hubo colisión. */
  idOf: Map<ModdleElement, string>;
  laneOf: Map<string, string>;
  /** `moddle node id -> original id of its innermost lane` (#516): `laneOf` only has the label. */
  laneIdOf: Map<string, string>;
  /** `original lane id -> original id of the lane that contains it` (#516). */
  laneParents: Record<string, string>;
  defaultFlowIds: Set<string>;
  sequenceFlows: ModdleElement[];
  /** Subprocesos en post-orden: el más interno se aplana primero. */
  boxes: SubprocessBox[];
  boxIds: Set<string>;
  subprocesses: Record<string, SubprocessInfo>;
  /** Posición en el documento de cada `flowElement`, para ordenar `unsupported`. */
  order: Map<ModdleElement, number>;
  /** Elementos fuera del perfil soportado, ya descartados del IR. */
  unsupportedEls: Set<ModdleElement>;
  /**
   * `id del boundary -> host moddle y si interrumpe`, para resolver `attachedTo` tras el recorrido;
   * `el` is the boundary itself, which `subprocessPassages` may still send to `unsupported`.
   */
  boundaryHosts: Map<string, { el: ModdleElement; host: ModdleElement; interrupting: boolean }>;
  /** `id del boundary -> literal en bruto de `cancelActivity``, leído del texto del XML. */
  rawCancel: ReadonlyMap<string, string>;
  /** `id del event gateway -> literal en bruto de `instantiate``, leído del texto del XML. */
  rawInstantiate: ReadonlyMap<string, string>;
  /** ADR-033 § 3: `host activity id -> raw `loopMaximum` literal` (`rawLoopMaximum`). */
  rawLoopMaximum: ReadonlyMap<string, string>;
  /** ADR-033 § 4: `activity id -> raw isSequential literal` (`rawMultiInstanceSequential`). */
  rawSequential: ReadonlyMap<string, string>;
  unsupported: { at: number; element: UnsupportedElement }[];
}

function addUnsupported(
  el: ModdleElement,
  construction: UnsupportedConstruction | undefined,
  c: Collector,
): void {
  c.unsupportedEls.add(el);
  c.unsupported.push({
    at: c.order.get(el) ?? c.order.size,
    element: {
      id: el.id,
      qname: el.$type,
      name: el.name ?? '',
      ...(construction === undefined ? {} : { construction }),
    },
  });
}

/**
 * Id definitivo del elemento. `el.id` ya viene sanitizado si el XML lo necesitaba
 * (`sanitizeXmlIds`, aplicado antes de `moddle.fromXML`), así que aquí solo queda la rama de
 * colisión, que se activa con archivos mal formados o al aplanar ids que ya venían repetidos.
 * El id nuevo (o el sanitizado) queda registrado en `source.originalIds`.
 */
function claimId(el: ModdleElement, c: Collector): string {
  const cached = c.idOf.get(el);
  if (cached !== undefined) return cached;

  let id = el.id;
  // Un `Task_2` acuñado aquí le gana el id a un elemento legítimo `Task_2` visitado después (que
  // pasaría a `Task_3`, con `originalIds` coherente). Hoy la rama es inalcanzable: moddle descarta
  // los duplicados antes de llegar aquí y `sanitizeIds` reserva los NCName válidos del documento.
  if (c.used.has(id)) id = newId(el.$type.replace('bpmn:', ''), c.used);

  c.used.add(id);
  c.originalIds[id] = c.sanitizedToOriginal.get(el.id) ?? el.id;
  c.idOf.set(el, id);
  return id;
}

/**
 * `id de nodo -> etiqueta del carril` (y su id, #516), recursivo por `childLaneSet`: el carril
 * hijo se visita después del padre, así que el nodo se queda con el más interno.
 */
function collectLanes(laneSets: readonly ModdleElement[], c: Collector, parent?: string): void {
  for (const laneSet of laneSets) {
    for (const lane of laneSet.lanes ?? []) {
      const label = lane.name ?? lane.id;
      const id = c.sanitizedToOriginal.get(lane.id) ?? lane.id;
      if (parent !== undefined) c.laneParents[id] = parent;
      for (const ref of lane.flowNodeRef ?? []) {
        c.laneOf.set(ref.id, label);
        c.laneIdOf.set(ref.id, id);
      }
      if (lane.childLaneSet) collectLanes([lane.childLaneSet], c, id);
    }
  }
}

/**
 * Recorre un contenedor (`bpmn:process` o `bpmn:subProcess`) en orden de documento y registra
 * sus nodos. Los subprocesos embebidos se recorren en línea, así que el IR sale ya plano salvo
 * por el recableado, que hace `flattenBox`.
 */
function walk(container: ModdleElement, subprocessId: string | undefined, c: Collector): void {
  collectLanes(container.laneSets ?? [], c);

  // Un boundary solo entra al perfil si tiene por dónde seguir (R-BND-1), y sus flujos viven en
  // este mismo contenedor. Los `<bpmn:outgoing>` del elemento no sirven: son opcionales en el XML.
  // R-EVG-1 needs more of the same walk over the flows: who each one reaches, and how many flows
  // enter and leave every element.
  const hasOutgoing = new Set<ModdleElement>();
  const targets = new Map<ModdleElement, ModdleElement[]>();
  const inDegree = new Map<ModdleElement, number>();
  const outDegree = new Map<ModdleElement, number>();
  const bump = (counts: Map<ModdleElement, number>, el: ModdleElement): void => {
    counts.set(el, (counts.get(el) ?? 0) + 1);
  };
  for (const el of container.flowElements ?? []) {
    if (el.$type !== 'bpmn:SequenceFlow') continue;
    if (el.sourceRef !== undefined) {
      hasOutgoing.add(el.sourceRef);
      bump(outDegree, el.sourceRef);
    }
    if (el.targetRef !== undefined) bump(inDegree, el.targetRef);
    if (el.sourceRef === undefined || el.targetRef === undefined) continue;
    targets.set(el.sourceRef, [...(targets.get(el.sourceRef) ?? []), el.targetRef]);
  }

  const ctx: ProfileContext = {
    hasOutgoing,
    inDegree,
    rawCancel: c.rawCancel,
    rawInstantiate: c.rawInstantiate,
    inProfile: eventGatewayProfile(container, targets, inDegree, outDegree, c.rawInstantiate),
    rawSequential: c.rawSequential,
  };

  for (const el of container.flowElements ?? []) {
    c.order.set(el, c.order.size);

    if (el.$type === 'bpmn:SequenceFlow') {
      c.sequenceFlows.push(el);
      continue;
    }
    if (el.default) c.defaultFlowIds.add(el.default.id);

    const construction = unsupportedConstruction(el, ctx);

    // Solo se aplana el subproceso embebido sin ningún detalle fuera de perfil. En particular,
    // los marcadores y quantities deben sobrevivir hasta `validate` como E-NOSOP (LILA-163).
    if (el.$type === 'bpmn:SubProcess' && construction === undefined) {
      const id = claimId(el, c);
      c.boxIds.add(id);
      const lane = c.laneOf.get(el.id);
      c.subprocesses[id] = {
        name: el.name ?? '',
        ...(lane === undefined ? {} : { lane }),
        ...(subprocessId === undefined ? {} : { parent: subprocessId }),
      };
      walk(el, id, c);

      const box: SubprocessBox = { id, startIds: [], endIds: [] };
      for (const child of el.flowElements ?? []) {
        const childId = c.idOf.get(child);
        if (childId === undefined) continue;
        const type = c.nodes[childId]?.type;
        // `terminate` no es pass-through: mata el caso entero (R-EVT-5), sobrevive al aplanado.
        if (type === 'start') box.startIds.push(childId);
        else if (type === 'end') box.endIds.push(childId);
      }
      // Post-orden: el subproceso más interno se aplana antes que el que lo contiene.
      c.boxes.push(box);
      continue;
    }

    const type = construction === undefined ? nodeTypeOf(el) : undefined;
    // Lo que está fuera del perfil (boundary events, gateways complejos, marcadores de bucle…)
    // no entra al IR, pero se devuelve en `ParseResult.unsupported` para que el validador pueda
    // emitir `E-NOSOP` con el detalle normativo (LILA-021, LILA-163) sin volver a leer el XML.
    if (type === undefined) {
      addUnsupported(el, construction, c);
      continue;
    }

    const id = claimId(el, c);
    const lane = c.laneOf.get(el.id);
    c.nodes[id] = {
      type,
      name: el.name ?? '',
      ...(lane === undefined ? {} : { lane }),
      ...(subprocessId === undefined ? {} : { subprocessId }),
      incoming: [],
      outgoing: [],
    };
    // ADR-033 § 3: the loop marker reaches the IR only on a task; `testBefore` and
    // `loopCondition` are ignored, the scenario's `loop` decides (R-LOOP-2).
    if (type === 'task' && el.loopCharacteristics?.$type === 'bpmn:StandardLoopCharacteristics') {
      const maximum = loopMaximumOf(c.rawLoopMaximum.get(el.id));
      c.nodes[id]!.loop = maximum === undefined ? {} : { maximum };
    }
    // ADR-033 § 4: only a task with the marker carries `multiInstance`; every other node keeps
    // its exact shape.
    const multiInstance = type === 'task' ? multiInstanceOf(el, c.rawSequential) : undefined;
    if (multiInstance !== undefined) c.nodes[id]!.multiInstance = multiInstance;
    if (el.$type === 'bpmn:BoundaryEvent' && el.attachedToRef !== undefined) {
      c.boundaryHosts.set(id, {
        el,
        host: el.attachedToRef,
        interrupting: interruptingOf(el, c.rawCancel) !== false,
      });
    }
  }
}

/**
 * Aplana un subproceso embebido (R-PLAN-1 y R-PLAN-2): el subproceso desaparece como nodo, sus
 * flujos entrantes pasan a apuntar al sucesor del `start` interno y los flujos que entraban a
 * cada `end` interno pasan a apuntar al destino de la salida del subproceso. El `start` y el
 * `end` internos desaparecen: son pass-through, y el IR no tiene un tipo de nodo pass-through
 * (dejarlos como `start`/`end` los convertiría en generador de casos y en sumidero de tokens,
 * que es justo lo que R-PLAN-2 y R-PLAN-5 prohíben).
 */
function flattenBox(box: SubprocessBox, c: Collector): void {
  const entries = Object.entries(c.flows);
  const inflowIds = entries.filter(([, f]) => f.to === box.id).map(([id]) => id);
  const outflowIds = entries.filter(([, f]) => f.from === box.id).map(([id]) => id);

  // ponytail: con varios `start` internos solo se recablea el primero; los demás quedan como
  // nodos `start` sueltos. Techo: un subproceso multi-start (poco frecuente) arranca una sola
  // rama. Camino: emitir un `and` fork sintético si aparece un caso real que lo pida.
  const firstStart = box.startIds[0];
  if (inflowIds.length > 0 && firstStart !== undefined) {
    const startOut = entries.filter(([, f]) => f.from === firstStart);
    const entry = startOut[0]?.[1].to;
    if (entry !== undefined) {
      for (const id of inflowIds) c.flows[id]!.to = entry;
      for (const [id] of startOut) delete c.flows[id];
      delete c.nodes[firstStart];
    }
  }

  // Con varios `end` internos, todos apuntan a la salida del subproceso (R-PLAN-2).
  const exit = outflowIds[0] === undefined ? undefined : c.flows[outflowIds[0]]?.to;
  if (exit !== undefined) {
    for (const endId of box.endIds) {
      for (const [id, flow] of entries) {
        if (flow.to === endId && c.flows[id] !== undefined) c.flows[id]!.to = exit;
      }
      delete c.nodes[endId];
    }
  }

  // Lo que quede tocando al subproceso (sus salidas ya recableadas, o flujos que no se pudieron
  // recablear porque el subproceso no declara start/end) se elimina: el subproceso ya no existe
  // como nodo y un flujo colgante rompería el IR.
  for (const [id, flow] of Object.entries(c.flows)) {
    if (flow.from === box.id || flow.to === box.id) delete c.flows[id];
  }
}

/**
 * ADR-033 § 6: the entry and exit flows of every embedded sub-process, once flattening is done,
 * or `undefined` when no boundary event is attached to a sub-process (the IR then stays as it
 * was). A flow enters a sub-process when its target is inside it and its source is not, and
 * leaves it the other way round; "inside" follows `parent` (R-BND-15). Read from the flattened
 * flows rather than from the redirections themselves because flattening a nested sub-process
 * first rewires a flow that the outer flattening later deletes.
 *
 * A boundary whose sub-process has no entry or no exit flow leaves the profile here, as
 * `E-NOSOP` `boundaryEvent`, with its outgoing flows (§ 3), exactly as if `boundaryHost` had
 * refused it.
 */
function subprocessPassages(c: Collector): Record<string, SubprocessIR> | undefined {
  const onSubprocess = [...c.boundaryHosts.keys()].filter((id) => {
    const host = c.nodes[id]?.attachedTo;
    return host !== undefined && c.boxIds.has(host);
  });
  if (onSubprocess.length === 0) return undefined;

  const chainOf = (nodeId: string): Set<string> => {
    const chain = new Set<string>();
    for (let s = c.nodes[nodeId]?.subprocessId; s !== undefined && !chain.has(s); s = c.subprocesses[s]?.parent) chain.add(s);
    return chain;
  };
  const passages = (): Record<string, SubprocessIR> => {
    const out: Record<string, SubprocessIR> = {};
    for (const [id, info] of Object.entries(c.subprocesses)) {
      out[id] = { ...(info.parent === undefined ? {} : { parent: info.parent }), entryFlows: [], exitFlows: [] };
    }
    for (const [flowId, flow] of Object.entries(c.flows)) {
      const from = chainOf(flow.from);
      const to = chainOf(flow.to);
      for (const s of to) if (!from.has(s)) out[s]?.entryFlows.push(flowId);
      for (const s of from) if (!to.has(s)) out[s]?.exitFlows.push(flowId);
    }
    return out;
  };

  const before = passages();
  let dropped = false;
  for (const id of onSubprocess) {
    const passage = before[c.nodes[id]!.attachedTo!];
    if (passage !== undefined && passage.entryFlows.length > 0 && passage.exitFlows.length > 0) continue;
    const { el } = c.boundaryHosts.get(id)!;
    delete c.nodes[id];
    addUnsupported(el, 'boundaryEvent', c);
    for (const flow of c.sequenceFlows) {
      if (flow.sourceRef !== el) continue;
      const flowId = c.idOf.get(flow);
      if (flowId !== undefined) delete c.flows[flowId];
      c.unsupported.push({
        at: c.order.get(flow) ?? c.order.size,
        element: { id: flow.id, qname: flow.$type, name: flow.name ?? '' },
      });
    }
    dropped = true;
  }
  if (!dropped) return before;
  const remaining = onSubprocess.some((id) => c.nodes[id] !== undefined);
  return remaining ? passages() : undefined;
}

/** A scenario as far as choosing the process goes: only its `elements` keys count. */
export type TargetingScenario = { readonly elements?: unknown } | null | undefined;

/** Options of `parseBpmn`. */
export interface ParseBpmnOptions {
  /**
   * #546: the scenarios of the process document (all of them: the app's panel, its Run, `compare`
   * and the exports must agree on one process). The `bpmn:process` that holds most of the union of
   * their `elements` keys is simulated, wherever its pool is in the document; with no keys, none
   * the file knows, or a tie, the first executable non-empty process, else the first non-empty one.
   * A single `.bpmn` run with an explicit scenario passes just that scenario.
   */
  scenarios?: Iterable<TargetingScenario> | undefined;
  /**
   * R-PLAN-6: the processes a call activity marked `lila:expand="true"` may call, by BPMN process
   * id: the other processes of the `.lila` (`calledModels`). Without it every call activity stays
   * a task with its own duration (R-PLAN-4).
   */
  called?: ReadonlyMap<string, string> | undefined;
}

/** An element of a process that is not the simulated one: where it is (#546). */
export interface ForeignElement {
  processId: string;
  processName: string;
}

export interface ParseResult {
  ir: ProcessIR;
  /** R-PLAN-6: marked call activities that could not be expanded (`E-LLAMADA` in `validate`). */
  callProblems: CallProblem[];
  /**
   * Ids de los demás `bpmn:process` del archivo, que no se parsearon. Multiproceso: el IR es
   * de **un** proceso (un solo grafo de tokens, `LILA_MODELER_ESTRUCTURA.md` § 6), así que se
   * toma el proceso al que apuntan los escenarios (`ParseBpmnOptions.scenarios`, #546); si no, el
   * primer `bpmn:process` ejecutable y no vacío; si ninguno es ejecutable, el primero no vacío. Los demás se listan aquí para que la CLI avise, no se simulan.
   */
  ignoredProcessIds: string[];
  /**
   * #546: the flow element ids of the ignored processes, with the process that has them, so a
   * scenario entry for one of them can say where it is (`validateScenario`'s `elsewhere`).
   * Optional for hand-built results.
   */
  elsewhere?: Record<string, ForeignElement>;
  /**
   * Elementos del XML que no entraron al IR por estar fuera del perfil soportado, en orden de
   * aparición en el documento: los nodos no soportados y los `sequenceFlow` descartados por
   * tocarlos. `parseBpmn` no emite el error ni formatea el texto — eso corresponde al validador
   * (LILA-021); sí conserva la fila exacta del catálogo (LILA-163).
   */
  unsupported: UnsupportedElement[];
  /** Cantidad de message flows ignorados en todo el archivo (R-PERF-3). */
  messageFlowCount: number;
  /** Ids de sequence flows del proceso elegido cuya condición se ignora (R-PERF-4). */
  conditionFlowIds: string[];
  /** The flattened embedded sub-processes, by IR id (#454). Optional for hand-built results. */
  subprocesses?: Record<string, SubprocessInfo>;
  /**
   * The lanes of the simulated process, `original id -> label` (the label `Node.lane` carries),
   * and the pool (participant) that draws it, if any: the process document (#509) needs their ids
   * to find their extended attributes. Optional for hand-built results.
   */
  lanes?: Record<string, string>;
  /**
   * `IR id -> original id of its innermost lane`, for the nodes and the flattened sub-processes
   * (#516): `Node.lane` is only the label, and two lanes can share it.
   */
  nodeLanes?: Record<string, string>;
  /** `original lane id -> original id of its parent lane`, for the nested lanes (#516). */
  laneParents?: Record<string, string>;
  pool?: string;
  /** The pool's name, when it has one (#516). */
  poolName?: string;
  /**
   * The BPMN `$type` of every IR node and flattened sub-process, by IR id (#509): the IR flattens
   * every task variant, call activities included, to `task`, and the process document needs the
   * original type to pick the element's extended attributes. Optional for hand-built results.
   */
  types?: Record<string, string>;
}

/** `original id -> label` of every lane of `laneSets`, nested ones included. */
function laneLabels(laneSets: readonly ModdleElement[], original: (id: string) => string, into: Record<string, string> = {}): Record<string, string> {
  for (const laneSet of laneSets) {
    for (const lane of laneSet.lanes ?? []) {
      into[original(lane.id)] = lane.name ?? lane.id;
      if (lane.childLaneSet) laneLabels([lane.childLaneSet], original, into);
    }
  }
  return into;
}

/** Construcciones de coreografía/conversación que no viven dentro de `process.flowElements`. */
function collectUnsupportedRootElement(root: ModdleElement, c: Collector): void {
  const visit = (el: ModdleElement): void => {
    const construction = TYPE_CONSTRUCTIONS[el.$type];
    if (construction !== undefined) {
      c.order.set(el, c.order.size);
      addUnsupported(el, construction, c);
    }
    for (const child of el.flowElements ?? []) visit(child);
    for (const child of el.conversations ?? []) visit(child);
    for (const child of el.conversationNodes ?? []) visit(child);
  };

  if (
    root.$type === 'bpmn:Choreography' ||
    root.$type === 'bpmn:GlobalChoreographyTask' ||
    root.$type === 'bpmn:Collaboration'
  ) {
    visit(root);
  }
}

function countMessageFlows(definitions: ModdleElement): number {
  let count = 0;
  for (const root of definitions.rootElements ?? []) count += root.messageFlows?.length ?? 0;
  return count;
}

function isNonEmptyProcess(el: ModdleElement): boolean {
  return (el.flowElements ?? []).length > 0;
}

/**
 * Every flow element id of a process, embedded sub-processes included: the sanitized ids, which
 * are the IR's and the ones a scenario writes (R-DURA-4).
 */
function elementIdsOf(el: ModdleElement): Set<string> {
  const ids = new Set<string>();
  const visit = (container: ModdleElement): void => {
    for (const child of container.flowElements ?? []) {
      if (child.id !== undefined) ids.add(child.id);
      visit(child);
    }
  };
  visit(el);
  return ids;
}

/**
 * #546: the process the scenarios target: the one that holds the most of their ids, wherever its
 * pool is in the document. A majority, not unanimity, because the editor seeds the start and task
 * of the pool left on the canvas when the other one is deleted (#420), and pasting the deleted pool
 * back must still run it. With no ids, none the file knows, or a tie, `undefined`: the caller
 * keeps the document-order rule, and the entries of the other process come out as
 * E-ELEMENTO-DESCONOCIDO naming where they are (`elsewhere`).
 */
function targetedProcess(
  processes: readonly ModdleElement[],
  idsOf: ReadonlyMap<ModdleElement, ReadonlySet<string>>,
  wanted: readonly string[],
): ModdleElement | undefined {
  const counts = processes
    .map((el) => ({ el, n: wanted.filter((id) => idsOf.get(el)?.has(id) === true).length }))
    .sort((a, b) => b.n - a.n);
  const [first, second] = counts;
  return first !== undefined && first.n > 0 && first.n > (second?.n ?? 0) ? first.el : undefined;
}

/** The union of the `elements` keys of `scenarios`: what `targetedProcess` counts. */
function scenarioElementIds(scenarios: Iterable<TargetingScenario>): string[] {
  const ids = new Set<string>();
  for (const scenario of scenarios) {
    const elements = scenario?.elements;
    if (elements !== null && typeof elements === 'object') for (const id of Object.keys(elements)) ids.add(id);
  }
  return [...ids];
}

/**
 * Id rescatado del texto de un "unparsable content": moddle-xml tira el elemento entero cuando su
 * `id` no pasa su gramática de QName ("illegal ID <9Task_bad>") o cuando ya lo había visto
 * ("duplicate ID <Task_1>"). En los dos casos el id solo sobrevive dentro del mensaje.
 */
const DISCARDED_ID = /(?:illegal|duplicate) ID <([^>]+)>/;

/**
 * Posición del elemento que moddle no pudo leer, dentro de "unparsable content ... detected
 * line: N column: C". Línea y columna son **0-based** sobre el XML que leyó moddle (el ya
 * saneado), y apuntan justo al `<` del elemento descartado.
 */
const DETECTED_AT = /detected line: (\d+) column: (\d+)/;

/** Espacio de nombres de BPMN 2.0, el único cuyos `process` delimitan un proceso del archivo. */
const BPMN_NS = 'http://www.omg.org/spec/BPMN/20100524/MODEL';

/** Declaraciones que atan un prefijo —o el espacio por defecto— al espacio de nombres de BPMN. */
const XMLNS_BPMN = new RegExp(`xmlns(?::([\\w.-]+))?\\s*=\\s*["']${BPMN_NS}["']`, 'g');

/**
 * Comentarios, CDATA e instrucciones de proceso: los únicos sitios donde un `<` crudo no abre un
 * elemento. Se tapan con espacios (conservando los saltos de línea, y por tanto las posiciones)
 * para que un `<!-- <bpmn:process id="Falso"> -->` no invente un tramo.
 */
const NO_ES_MARKUP = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>/g;

/** `id` del `<…:process>`, con comillas dobles o simples (las dos son XML válido). */
const PROCESS_ID_ATTR = /\sid\s*=\s*(?:"([^"]*)"|'([^']*)')/;

/**
 * Apertura de un `<…localName …>`, con sus atributos capturados y con cualquier prefijo. La
 * captura entiende las comillas: un `>` crudo dentro de un valor (`name="Plazo > 2 días"`) es XML
 * válido y no cierra la etiqueta (hallazgo del QA de #361).
 */
function startTagRegex(localName: string): RegExp {
  return new RegExp(`<(?:[\\w.-]+:)?${localName}(?![\\w.-])((?:[^>"']|"[^"]*"|'[^']*')*)>`, 'g');
}

/**
 * Los atributos de esa apertura, uno a uno y en orden: `name="…"` o `name='…'`. Se recorren en
 * secuencia (no se busca el nombre suelto) para que un `cancelActivity="…"` escrito dentro del
 * valor de otro atributo no pase por el real.
 */
const ATTR = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * `id del elemento -> literal en bruto de `attribute``, en un solo barrido del XML **ya saneado**
 * (así los ids coinciden con los de moddle) sobre las aperturas de `<…localName …>`. Los
 * elementos que no declaran el atributo no aparecen en el mapa, que es lo que `interruptingOf`
 * (y `eventGatewayProfile`) leen como "ausente".
 *
 * ponytail: existe solo porque moddle colapsa los literales de `xsd:boolean` y el original ya no
 * se puede recuperar del árbol — `$attrs` guarda los atributos desconocidos y `cancelActivity`
 * e `instantiate` están en el metamodelo, así que ahí tampoco quedan.
 */
export function rawAttributeLiterals(xml: string, localName: string, attribute: string): Map<string, string> {
  const literals = new Map<string, string>();
  for (const [, attrs = ''] of xml.replace(NO_ES_MARKUP, ' ').matchAll(startTagRegex(localName))) {
    let id: string | undefined;
    let raw: string | undefined;
    for (const [, name, dq, sq] of attrs.matchAll(ATTR)) {
      if (name === 'id') id ??= dq ?? sq;
      else if (name === attribute) raw ??= dq ?? sq;
    }
    if (id === undefined || raw === undefined) continue;
    literals.set(id, raw);
  }
  return literals;
}

/** Any opening or closing tag, with its prefix, local name and attributes (quote-aware). */
const ANY_TAG = /<(\/?)(?:[\w.-]+:)?([\w.-]+)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;

/**
 * ADR-033 § 3: `id of the enclosing activity -> raw `loopMaximum` literal` of every
 * `<…standardLoopCharacteristics …>` in the **sanitized** XML. moddle reads `loopMaximum` (an
 * `xsd:integer`) with `parseInt`, so `"3.5"`, `"+3"` and `"3abc"` arrive as `3`; the cap is read
 * raw, as `cancelActivity` is (R-BND-10). The marker usually has no id of its own (bpmn-js writes
 * none), so it is keyed by its parent element, found with a stack of the open tags.
 */
export function rawLoopMaximum(xml: string): Map<string, string> {
  return rawMarkerLiterals(xml, 'standardLoopCharacteristics', 'loopMaximum');
}

/**
 * ADR-033 § 4: `id of the enclosing activity -> raw `isSequential` literal` of every
 * `<…multiInstanceLoopCharacteristics …>`, for the same reasons: moddle collapses the
 * `xsd:boolean` (`"1"` arrives as `false`) and the marker rarely has an id of its own.
 */
export function rawMultiInstanceSequential(xml: string): Map<string, string> {
  return rawMarkerLiterals(xml, 'multiInstanceLoopCharacteristics', 'isSequential');
}

/**
 * `id of the parent element -> raw literal of `attribute`` on every `<…localName …>` of the
 * sanitized XML, keyed by the element that encloses it, found with a stack of the open tags.
 * Markers that do not declare the attribute are not in the map ("absent").
 */
function rawMarkerLiterals(xml: string, localName: string, attribute: string): Map<string, string> {
  const literals = new Map<string, string>();
  const open: (string | undefined)[] = [];
  for (const [, closing, name, attrs = ''] of xml.replace(NO_ES_MARKUP, ' ').matchAll(ANY_TAG)) {
    if (closing === '/') {
      open.pop();
      continue;
    }
    let id: string | undefined;
    let raw: string | undefined;
    for (const [, key, dq, sq] of attrs.matchAll(ATTR)) {
      if (key === 'id') id ??= dq ?? sq;
      else if (key === attribute) raw ??= dq ?? sq;
    }
    const host = open[open.length - 1];
    if (name === localName && host !== undefined && raw !== undefined) literals.set(host, raw);
    if (!attrs.trimEnd().endsWith('/')) open.push(id);
  }
  return literals;
}

/**
 * ADR-033 § 3: the loop cap from the raw `loopMaximum` literal. Only a trimmed decimal integer
 * literal (`/^\d+$/`) of at least 1 caps the loop; absent, `0`, a sign, a fraction or any other
 * text means no cap. So does a literal beyond `Number.MAX_SAFE_INTEGER`: no run reaches it, and
 * reading it as no cap makes `probability: 1` an `E-BUCLE-SIN-SALIDA` instead of an endless run.
 */
function loopMaximumOf(raw: string | undefined): number | undefined {
  const trimmed = raw?.trim();
  if (trimmed === undefined || !/^\d+$/.test(trimmed)) return undefined;
  const maximum = Number(trimmed);
  return Number.isSafeInteger(maximum) && maximum >= 1 ? maximum : undefined;
}

/**
 * Apertura (con sus atributos capturados) o cierre de un `<…:process …>` **de BPMN**, con el
 * prefijo (o la ausencia de prefijo) que declare este archivo: un `<x:process>` de una extensión
 * ajena no abre ni cierra tramo. Global: barre el XML entero, no línea a línea. Si el archivo no
 * declara el espacio de nombres de forma legible, acepta cualquier prefijo, que es lo de antes.
 */
function processTagRegex(xml: string): RegExp {
  const prefijos = [
    ...new Set(
      [...xml.matchAll(XMLNS_BPMN)].map((m) =>
        m[1] === undefined ? '' : `${m[1].replace(/[.-]/g, '\\$&')}:`,
      ),
    ),
  ];
  const ns = prefijos.length === 0 ? '(?:[\\w.-]+:)?' : `(?:${prefijos.join('|')})`;
  return new RegExp(`<${ns}process(?![\\w.-])([^>]*)>|</${ns}process\\s*>`, 'g');
}

/** `bpmn:Process` que contiene al elemento, subiendo por `$parent`. */
function ownerProcessId(el: ModdleElement | undefined): string | undefined {
  for (let p = el; p !== undefined; p = p.$parent) {
    if (p.$type === 'bpmn:Process') return p.id;
  }
  return undefined;
}

/**
 * Ubica un aviso de moddle en el `bpmn:process` donde ocurrió (LILA-196): un id duplicado en un
 * pool que Lila no simula no puede bloquear al que sí, y uno fuera de todo proceso
 * (`bpmn:message`, `bpmn:signal`, …) no es nodo ni flujo de ninguno.
 *
 * Trabaja con **offsets absolutos** sobre el XML saneado —el texto que leyó moddle—, no con
 * líneas: los exports minificados vienen en una sola línea y una línea puede cerrar un proceso y
 * abrir el siguiente. Los tramos salen de un barrido global de `PROCESS_TAG` (los `bpmn:process`
 * no anidan) y la posición del aviso, de convertir su `line`/`column` a offset.
 *
 * Falla cerrado: si el aviso no dice dónde ocurrió, se atribuye al proceso simulado y aborta;
 * nunca se despacha como “de otro proceso”.
 *
 * ponytail: los tramos se buscan con regex, no recorriendo el XML. Techo: un `>` dentro del
 * valor de un atributo del propio `<process …>`, o un `<bpmn:process>` dentro del subconjunto
 * interno de un `<!DOCTYPE …>`, cortarían el tramo donde no toca. Camino: si aparece un export
 * real así, tomar los offsets del propio lector (saxen) en vez del texto.
 */
function warningProcessLocator(
  xml: string,
  simulatedProcessId: string,
): (message: string) => string | undefined {
  // Los tramos se buscan sobre el XML con lo que no es markup tapado; las posiciones no se mueven
  // porque el relleno conserva la longitud y los saltos de línea.
  const markup = xml.replace(NO_ES_MARKUP, (t) => t.replace(/[^\n]/g, ' '));
  const spans: { start: number; end: number; id: string | undefined }[] = [];
  let open: { start: number; id: string | undefined } | undefined;
  for (const tag of markup.matchAll(processTagRegex(markup))) {
    const attrs = tag[1];
    const end = tag.index + tag[0].length;
    if (attrs === undefined) {
      // Cierre: termina el tramo abierto (si el XML cierra sin abrir, no hay nada que cerrar).
      if (open !== undefined) spans.push({ ...open, end });
      open = undefined;
      continue;
    }
    // Una apertura sin su cierre (XML malformado) termina donde empieza la siguiente.
    if (open !== undefined) spans.push({ ...open, end: tag.index });
    const id = PROCESS_ID_ATTR.exec(attrs);
    const abierto = { start: tag.index, id: id?.[1] ?? id?.[2] };
    if (attrs.endsWith('/')) {
      spans.push({ ...abierto, end });
      open = undefined;
    } else open = abierto;
  }
  if (open !== undefined) spans.push({ ...open, end: xml.length });

  const lineStarts = [0];
  for (let i = xml.indexOf('\n'); i !== -1; i = xml.indexOf('\n', i + 1)) lineStarts.push(i + 1);

  return (message) => {
    const at = DETECTED_AT.exec(message);
    const start = at === null ? undefined : lineStarts[Number(at[1])];
    if (start === undefined) return simulatedProcessId;
    const offset = start + Number(at?.[2]);
    const span = spans.find((s) => offset >= s.start && offset < s.end);
    if (span === undefined) return undefined; // fuera de todo `bpmn:process`
    return span.id ?? simulatedProcessId; // tramo sin `id` legible: también falla cerrado
  };
}

/**
 * Traduce un aviso crudo de bpmn-moddle a `SourceWarning` (LILA-185/#198): aplana el mensaje a
 * una sola línea y rescata el id afectado y el proceso donde ocurrió, de donde los haya. Para una
 * referencia rota (`unresolved reference`), moddle da `element` (quien declara la referencia) y
 * `property` (la propiedad rota), así que el proceso sale de subir por `$parent`. Para un elemento
 * descartado por completo (`unparsable content ... illegal ID <X>` o `... duplicate ID <X>`) no
 * hay `element`: el id solo aparece dentro del mensaje y el proceso, de la posición que cita.
 */
function toSourceWarning(
  w: ModdleWarning,
  locateProcess: (message: string) => string | undefined,
): SourceWarning {
  const message = w.message.replace(/\s+/g, ' ').trim();
  const elementId = w.element?.id ?? DISCARDED_ID.exec(message)?.[1];
  const processId = w.element === undefined ? locateProcess(message) : ownerProcessId(w.element);
  return {
    message,
    ...(elementId === undefined ? {} : { elementId }),
    ...(w.property === undefined ? {} : { property: w.property }),
    ...(processId === undefined ? {} : { processId }),
  };
}

/**
 * Lee el XML con bpmn-moddle (con la extensión `lila` cargada) y produce el IR ya aplanado.
 *
 * Antes de tocar bpmn-moddle, sanitiza en el propio texto del XML los ids que no son NCName
 * válido (`sanitizeXmlIds`): moddle-xml descarta de raíz cualquier elemento cuyo `id` no pase
 * su validación, así que un id ajeno inválido (algunos exports de Bizagi) tiene que arreglarse
 * antes de que bpmn-moddle lo vea, no después.
 */
export async function parseBpmn(xmlIn: string, options: ParseBpmnOptions = {}): Promise<ParseResult> {
  // R-PLAN-6: the marked call activities become embedded sub-processes before anything else.
  const expansion = options.called === undefined ? undefined : expandCallActivities(xmlIn, options.called);
  const { xml, sanitizedToOriginal } = sanitizeXmlIds(expansion?.xml ?? xmlIn);
  const moddle = BpmnModdle({ lila });
  const { rootElement: definitions, warnings: moddleWarnings } = await moddle.fromXML(xml);

  const processes = (definitions.rootElements ?? []).filter((el) => el.$type === 'bpmn:Process');
  const idsOf = new Map(processes.map((el) => [el, elementIdsOf(el)]));
  const main =
    targetedProcess(processes, idsOf, scenarioElementIds(options.scenarios ?? [])) ??
    processes.find((el) => el.isExecutable === true && isNonEmptyProcess(el)) ??
    processes.find(isNonEmptyProcess) ??
    processes[0];
  if (main === undefined) {
    throw new Error('El archivo no contiene ningún bpmn:process.');
  }
  const elsewhere: Record<string, ForeignElement> = {};
  for (const [el, ids] of idsOf) {
    if (el === main) continue;
    for (const id of ids) elsewhere[id] ??= { processId: el.id, processName: el.name ?? '' };
  }
  const locateProcess = warningProcessLocator(xml, main.id);

  const c: Collector = {
    nodes: {},
    flows: {},
    originalIds: {},
    sanitizedToOriginal,
    used: new Set(),
    idOf: new Map(),
    laneOf: new Map(),
    laneIdOf: new Map(),
    laneParents: {},
    defaultFlowIds: new Set(),
    sequenceFlows: [],
    boxes: [],
    boxIds: new Set(),
    subprocesses: {},
    order: new Map(),
    unsupportedEls: new Set(),
    boundaryHosts: new Map(),
    rawCancel: rawAttributeLiterals(xml, 'boundaryEvent', 'cancelActivity'),
    rawInstantiate: rawAttributeLiterals(xml, 'eventBasedGateway', 'instantiate'),
    rawLoopMaximum: rawLoopMaximum(xml),
    rawSequential: rawMultiInstanceSequential(xml),
    unsupported: [],
  };

  // Recorremos los root elements en orden de documento para que los E-NOSOP de diagramas de
  // coreografía/conversación se intercalen correctamente con los del proceso principal.
  for (const root of definitions.rootElements ?? []) {
    if (root === main) walk(main, undefined, c);
    else collectUnsupportedRootElement(root, c);
  }

  for (const el of c.sequenceFlows) {
    const from = el.sourceRef === undefined ? undefined : c.idOf.get(el.sourceRef);
    const to = el.targetRef === undefined ? undefined : c.idOf.get(el.targetRef);
    // Un flujo hacia un elemento fuera del perfil se omite en vez de dejarlo colgante, y se
    // reporta junto a él.
    if (from === undefined || to === undefined) {
      const touchesUnsupported =
        (el.sourceRef !== undefined && c.unsupportedEls.has(el.sourceRef)) ||
        (el.targetRef !== undefined && c.unsupportedEls.has(el.targetRef));
      if (touchesUnsupported) {
        c.unsupported.push({
          at: c.order.get(el) ?? c.order.size,
          element: { id: el.id, qname: el.$type, name: el.name ?? '' },
        });
      }
      continue;
    }

    c.flows[claimId(el, c)] = {
      from,
      to,
      name: el.name ?? '',
      isDefault: c.defaultFlowIds.has(el.id),
    };
  }

  for (const box of c.boxes) flattenBox(box, c);

  // `attachedTo` se resuelve con el mapa de ids ya completo: el host puede aparecer en el
  // documento después del boundary, y aplanar un subproceso no cambia el id de sus tareas.
  // ponytail: si el host no acabó en el grafo, el boundary se queda sin `attachedTo` y
  // `validate` lo marca inalcanzable, que es exactamente el diagnóstico que toca.
  for (const [id, { host, interrupting }] of c.boundaryHosts) {
    const hostId = c.idOf.get(host);
    // ADR-033 § 6: a flattened sub-process is no node, but it is still a host.
    if (hostId === undefined || (c.nodes[hostId] === undefined && !c.boxIds.has(hostId))) continue;
    c.nodes[id]!.attachedTo = hostId;
    // R-BND-10: solo el borde no interruptor lo lleva; ausente es interruptor, como en BPMN.
    if (!interrupting) c.nodes[id]!.interrupting = false;
  }
  const subprocesses = subprocessPassages(c);

  // `incoming`/`outgoing` se derivan al final, con los flujos ya recableados, en orden de
  // aparición en el documento.
  for (const [id, flow] of Object.entries(c.flows)) {
    c.nodes[flow.from]?.outgoing.push(id);
    c.nodes[flow.to]?.incoming.push(id);
  }

  const originalIds: Record<string, string> = {};
  for (const id of [...Object.keys(c.nodes), ...Object.keys(c.flows)]) {
    originalIds[id] = c.originalIds[id] ?? id;
  }

  return {
    ir: {
      id: main.id,
      name: main.name ?? '',
      nodes: c.nodes,
      flows: c.flows,
      ...(subprocesses === undefined ? {} : { subprocesses }),
      source: {
        exporter: definitions.exporter ?? '',
        exporterVersion: definitions.exporterVersion ?? '',
        originalIds,
        warnings: moddleWarnings.map((w) => toSourceWarning(w, locateProcess)),
        ...(expansion === undefined || Object.keys(expansion.qualified).length === 0
          ? {}
          : { qualifiedIds: expansion.qualified }),
        ...(expansion === undefined || Object.keys(expansion.expanded).length === 0
          ? {}
          : { calls: expansion.expanded }),
      },
    },
    callProblems: expansion?.problems ?? [],
    ignoredProcessIds: processes.filter((el) => el !== main).map((el) => el.id),
    elsewhere,
    unsupported: c.unsupported.sort((a, b) => a.at - b.at).map(({ element }) => element),
    messageFlowCount: countMessageFlows(definitions),
    conditionFlowIds: c.sequenceFlows
      .filter((flow) => flow.conditionExpression !== undefined)
      .map((flow) => flow.id),
    subprocesses: c.subprocesses,
    lanes: laneLabels(main.laneSets ?? [], (id) => sanitizedToOriginal.get(id) ?? id),
    nodeLanes: Object.fromEntries(
      [...c.idOf]
        .filter(([el, id]) => (c.nodes[id] !== undefined || c.subprocesses[id] !== undefined) && c.laneIdOf.has(el.id))
        .map(([el, id]) => [id, c.laneIdOf.get(el.id)!]),
    ),
    laneParents: c.laneParents,
    types: Object.fromEntries(
      [...c.idOf].filter(([, id]) => c.nodes[id] !== undefined || c.subprocesses[id] !== undefined).map(([el, id]) => [id, el.$type]),
    ),
    ...poolOf(definitions, main, sanitizedToOriginal),
  };
}

/** The participant whose `processRef` is `main`, as `{ pool: original id, poolName }`, or nothing. */
function poolOf(definitions: ModdleElement, main: ModdleElement, sanitizedToOriginal: ReadonlyMap<string, string>): { pool?: string; poolName?: string } {
  for (const root of definitions.rootElements ?? []) {
    const participant = (root.participants ?? []).find((p: ModdleElement) => p.processRef === main);
    if (participant !== undefined) {
      return { pool: sanitizedToOriginal.get(participant.id) ?? participant.id, ...(participant.name ? { poolName: participant.name } : {}) };
    }
  }
  return {};
}

/**
 * Lee el XML con bpmn-moddle y lo vuelve a serializar tal cual, sin pasar por el IR. Existe
 * para probar que el round-trip conserva lo que `parseBpmn` descarta (namespaces ajenos como
 * `bizagi:*`, que bpmn-moddle preserva de fábrica al no tener registrado su propio descriptor)
 * y porque la app (LILA-020+) la va a necesitar para exportar de vuelta al formato original.
 *
 * Mismo saneo de ids que `parseBpmn` y por la misma razón: un id no-NCName sin sanitizar hace
 * que moddle-xml descarte el elemento entero al leerlo (con sus `bizagi:*` adentro), antes de
 * que haya nada que reserializar.
 */
export async function roundTripXml(xmlIn: string): Promise<string> {
  const { xml } = sanitizeXmlIds(xmlIn);
  const moddle = BpmnModdle({ lila });
  const { rootElement } = await moddle.fromXML(xml);
  const { xml: out } = await moddle.toXML(rootElement);
  return out;
}
