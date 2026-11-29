# Lila Modeler — Semántica del motor v1

> Leer en: [English](../SEMANTICS.md)

Estado: normativo para v1 (hitos M0–M3). Fecha: 2026-09-03.

Este documento define **qué hace exactamente el motor** antes de que exista una línea de `sim.ts`.
Es la fuente de verdad para `packages/engine/src/core/` y para los tests de `test/semantics.test.ts`.
Deriva de `LILA_MODELER_ESTRUCTURA.md` secciones 3 (paridad Bizagi), 4 (ADR-009…023) y 6 (diseño del
motor); si algo aquí contradijera ese documento, gana el documento y este archivo se corrige.

Cada regla tiene un identificador estable (`R-XXX-n`) y el ticket que la prueba. El resumen
`regla → ticket` está en la sección 18. Los códigos de error (`E-…`) y de aviso (`W-…`) están en la
sección 17.

Convenciones de lectura: **error** aborta (`validate` devuelve `errors`, la CLI sale con código 1,
`simulate` no corre); **aviso** no aborta y viaja en `RunResult.warnings[]`.

---

## 1. Reglas duras

Valen en todo el documento y en todo el código.

- **R-DURA-1 — Segundos.** Todo tiempo del escenario y del `RunResult` es un número de **segundos**
  (float64), salvo `run.start`, que es un instante ISO-8601 con offset. Las duraciones de
  distribuciones, `warmup`, `duration`, `processingTime`, `interTriggerTimer`, las esperas y los
  tiempos del event log son segundos. *(prueba: LILA-013)*
- **R-DURA-2 — `baseTimeUnit` es presentación.** `run.baseTimeUnit` (`sec|min|hour|day`) **no**
  cambia ningún cálculo: solo la forma en que la CLI y la UI imprimen números (`format.ts`). Dos
  escenarios idénticos salvo `baseTimeUnit` producen el mismo `RunResult` numérico.
  *(prueba: LILA-013)*
- **R-DURA-3 — Dinero.** Todos los costos están expresados en `run.currency`. El motor no convierte
  divisas ni conoce tipos de cambio; `currency` es una etiqueta que viaja al resultado y al CSV.
  *(prueba: LILA-036)*
- **R-DURA-4 — El `id` BPMN es la única clave.** Las claves de `scenario.elements` son atributos
  `id` de BPMN (nodos o sequence flows). El **nombre nunca es clave** y nunca desambigua: dos
  elementos pueden llamarse igual. Los ids se conservan en todo el pipeline; los ids ajenos que no
  son NCName se sanitizan con un mapa reversible (ADR-012) y el escenario se escribe contra el id
  **sanitizado**. *(prueba: LILA-013, LILA-017)*
- **R-DURA-5 — `elements` faltante es error, sobrante es aviso.** Una clave de `elements` que no
  existe en el IR produce error `E-ELEMENTO-DESCONOCIDO` citando el id. Un elemento del IR sin entrada
  en `elements` toma los defaults degradantes (sección 14) y produce aviso solo cuando la ausencia
  cambia la semántica (start sin `interTriggerTimer`). En un archivo con varios procesos se simula
  el que contiene la mayoría de las claves de `elements` de los escenarios del proceso (su unión:
  la app, `run`, `compare`, `validate` y las exportaciones de un `.lila` cuentan todos los
  escenarios del proceso; una corrida de un `.bpmn`, los escenarios dados), esté donde esté su pool;
  sin claves, o con empate, el primer proceso ejecutable y no vacío, y si no, el primero no vacío.
  Una clave de otro proceso sigue siendo `E-ELEMENTO-DESCONOCIDO`, y su mensaje nombra ese proceso
  y el simulado (#546). *(prueba: LILA-013, LILA-042, #546)*
- **R-DURA-6 — Pureza.** `simulate(ir, scenario, opts)` es una función pura: mismos argumentos,
  mismo resultado. No lee reloj, ni disco, ni red, ni `Math.random`, ni variables globales.
  *(prueba: LILA-029, LILA-032)*

---

## 2. Perfil BPMN soportado en v1

Es la lista de la sección 3 del documento de estructura. Todo lo que aparece aquí tiene semántica
definida; todo lo demás cae en la sección 3 de este documento.

| Construcción BPMN | Tipo en el IR | Semántica |
|---|---|---|
| `bpmn:startEvent` sin disparador (*none*) | `start` | generador de casos (sección 10) |
| `bpmn:startEvent` con `timerEventDefinition` | `start` | generador de casos, idéntico al *none* |
| `bpmn:startEvent` con un único `messageEventDefinition` | `start` | generador de casos, idéntico al *none* (§9.2, R-MSG-1) |
| `bpmn:endEvent` sin disparador (*none*) | `end` | consume el token (§9) |
| `bpmn:endEvent` con un único `messageEventDefinition` | `end` | consume el token, idéntico al *none* (§9.2, R-MSG-2) |
| `bpmn:intermediateThrowEvent` sin disparador (*none*) o con un único `messageEventDefinition` | `throw` | hito: cuenta el paso, no consume tiempo (§9.2, R-THR-1) |
| `bpmn:endEvent` con `terminateEventDefinition` | `terminate` | mata todos los tokens del caso (§9) |
| `bpmn:intermediateCatchEvent` con `timerEventDefinition` | `timer` | retardo sin recurso (§9) |
| `bpmn:boundaryEvent` interruptor, con un único `timerEventDefinition`, adjunto a una tarea y con flujo de salida | `timer` con `attachedTo` | plazo que corta la tarea (§9) |
| `bpmn:boundaryEvent` no interruptor (`cancelActivity="false"` o `"0"`), con un único `timerEventDefinition`, adjunto a una tarea y con flujo de salida | `timer` con `attachedTo` e `interrupting: false` | plazo que crea un token en paralelo y deja la tarea corriendo (§9) |
| El mismo `bpmn:boundaryEvent` de tiempo, interruptor o no, adjunto a un subproceso embebido con al menos un flujo de entrada y uno de salida | `timer` con `attachedTo` = el subproceso | plazo sobre el subproceso; si interrumpe, cancela el trabajo de dentro (§9, R-BND-15…19) |
| `bpmn:boundaryEvent` interruptor, con un único `errorEventDefinition`, adjunto a una tarea o a un subproceso embebido con flujo de entrada y de salida, y con flujo de salida | `errorBoundary` con `attachedTo` | una fracción de las terminaciones del host sale por él (§9.3, R-ERR-1…5) |
| `bpmn:eventBasedGateway` exclusivo y que no instancia, con cada flujo de salida hacia un evento de rama | `eventGateway` | corre sus ramas; el primer retardo que vence se lleva el token (§9.1) |
| `bpmn:intermediateCatchEvent` con `timerEventDefinition` o `messageEventDefinition`, como rama de ese gateway | `timer` | espera con el tiempo propio de la rama, sin recurso (§9.1) |
| `bpmn:intermediateCatchEvent` con un único `messageEventDefinition` suelto, con un flujo de entrada y uno de salida | `timer` | espera con su propio tiempo, sin recurso (§9.2, R-MSG-3) |
| `bpmn:task` y todas sus variantes (`userTask`, `serviceTask`, `sendTask`, `receiveTask`, `manualTask`, `scriptTask`, `businessRuleTask`) | `task` | trabajo con duración y recursos (§11) |
| `bpmn:callActivity` | `task` | tarea con tiempo global (§4) |
| `bpmn:callActivity` con `lila:expand="true"` que llama a otro proceso del mismo `.lila` | — | ese proceso corre en su lugar, aplanado como un subproceso embebido (§4, R-PLAN-6) |
| `bpmn:task` (cualquier variante) o `bpmn:callActivity` con `standardLoopCharacteristics` | `task` con `loop` | se repite según el `loop` del escenario (§4.1, R-LOOP-1) |
| `multiInstanceLoopCharacteristics` en una tarea o call activity, con `isSequential` ausente, `"false"`, `"0"`, `"true"` o `"1"` | `task` con `multiInstance` | `N` instancias por entrada, todas a la vez o una tras otra (§4.2, R-MI-1…6) |
| `bpmn:subProcess` embebido (`triggeredByEvent="false"`, sin marcadores) | — | aplanado (§4) |
| `bpmn:exclusiveGateway` | `xor` | divergente: §6; convergente: mezcla pass-through |
| `bpmn:inclusiveGateway` | `or` | §7 |
| `bpmn:parallelGateway` | `and` | §8 |
| `bpmn:sequenceFlow` (con `isDefault` cuando el gateway lo declara) | `flow` | arista; lleva `probability` |
| `bpmn:laneSet` / `bpmn:lane` | `lane` en el nodo | solo etiqueta; sin efecto en la simulación |
| `bpmn:participant` (pools) | — | se simula un solo proceso (R-DURA-5); los procesos de los demás pools se leen y conservan, no se simulan |
| `bpmn:documentation`, `bpmn:textAnnotation`, `bpmn:association`, `bpmn:group`, `bpmn:dataObject*`, `bpmn:dataStore*`, `bpmn:*DI` | — | se leen y se preservan, **no** afectan a la simulación |

- **R-PERF-1 — Toda variante de tarea es `task`.** El tipo concreto de tarea no cambia nada del
  motor: solo su `processingTime`, sus `resources` y su `fixedCost`. *(prueba: LILA-018)*
- **R-PERF-2 — Un gateway convergente de tipo `xor` (una sola salida, varias entradas) es una
  mezcla sin espera**: cada token que llega sale inmediatamente por la única salida, sin sincronizar
  y sin consumir tiempo. *(prueba: LILA-026)*
- **R-PERF-3 — `bpmn:messageFlow` no transporta tokens.** Los flujos de mensaje entre pools se
  ignoran y producen aviso `W-MSGFLOW` una vez por archivo, citando cuántos se ignoraron. Se simula
  un solo proceso (R-DURA-5), así que un token no “salta” de pool. *(prueba: LILA-021, LILA-163)*
- **R-PERF-4 — `conditionExpression` se ignora.** Las condiciones de los sequence flows no se
  evalúan en v1: el ramaje es probabilístico, y las `conditions` del escenario (§6.1) rutean por los
  flujos que el caso ya recorrió, no por sus datos. Un flujo con
  `conditionExpression` produce aviso `W-COND` citando el id del flujo. *(prueba: LILA-021,
  LILA-163)*
- **R-PERF-5 — Varios start events son válidos.** Cada `start` con `interTriggerTimer` o
  `triggerCount` genera su propio flujo de llegadas, con su propio `triggerCount` y su propio
  stream de números aleatorios. Un `start` sin ninguno de los dos no genera nada y produce aviso
  `W-START-SIN-LLEGADAS`. *(prueba: LILA-026, LILA-186)*

---

## 3. Elementos no soportados y texto exacto del error

ADR-021: todo lo que no está en la sección 2 produce **error de validación explícito**, nunca un
fallo silencioso. El texto sigue el estilo de Bizagi (“no soportado por el simulador”).

- **R-NOSOP-1 — Plantilla exacta del mensaje.** Desde LILA-211 el motor habla dos idiomas: el
  inglés es el idioma por defecto y el español una traducción. Los dos textos son normativos, cada
  uno para su idioma. Sin nombre, en `en` y en `es`:

  ```
  {id} ({qname}): {construction} not supported by the simulator.
  ```

  ```
  {id} ({qname}): {construcción} no soportado por el simulador.
  ```

  Con nombre (`name` no vacío), en `en` y en `es`:

  ```
  {id} ({qname}, "{name}"): {construction} not supported by the simulator.
  ```

  ```
  {id} ({qname}, "{name}"): {construcción} no soportado por el simulador.
  ```

  `{qname}` es el nombre calificado BPMN (`bpmn:boundaryEvent`). `{construcción}` es exactamente el
  texto de la tabla siguiente, en la columna del idioma. El código del error es `E-NOSOP`.
  *(prueba: LILA-021, LILA-163, LILA-211)*

- **R-NOSOP-2 — Catálogo cerrado de `{construcción}`.** Ningún otro texto es válido. El `id` es
  el que viaja como dato en `ParseResult.unsupported[].construction` (LILA-211); el texto que se
  enseña sale del catálogo del idioma:

| Construcción detectada | `id` | `{construction}` (`en`) | `{construcción}` (`es`) |
|---|---|---|---|
| `bpmn:boundaryEvent` que no sea un temporizador (interrumpa o no) ni un evento de error interruptor adjunto a una tarea o a un subproceso embebido con flujo de salida: de mensaje/señal/…, de error no interruptor, sobre un subproceso sin flujo de entrada o sin flujo de salida, o sin flujo de salida | `boundaryEvent` | `event attached to an activity (boundary event)` | `evento adjunto a actividad (boundary event)` |
| `messageEventDefinition` en un evento intermedio de captura que no sea un evento de rama de un event-based gateway soportado (§9.1) ni un evento de captura suelto con un flujo de entrada y uno de salida (R-MSG-3); con ese único disparador, un evento de inicio, de fin o intermedio de lanzamiento está en el perfil (§9.2) | `messageEvent` | `message event` | `evento de mensaje` |
| `signalEventDefinition` | `signalEvent` | `signal event` | `evento de señal` |
| `linkEventDefinition` | `linkEvent` | `link event` | `evento de enlace` |
| `errorEventDefinition` | `errorEvent` | `error event` | `evento de error` |
| `escalationEventDefinition` | `escalationEvent` | `escalation event` | `evento de escalamiento` |
| `compensateEventDefinition` | `compensationEvent` | `compensation event` | `evento de compensación` |
| `conditionalEventDefinition` | `conditionalEvent` | `conditional event` | `evento condicional` |
| `cancelEventDefinition` | `cancelEvent` | `cancel event` | `evento de cancelación` |
| `multipleEventDefinition` / `parallelMultipleEventDefinition` | `multipleTriggerEvent` | `event with multiple triggers` | `evento con disparadores múltiples` |
| `bpmn:intermediateThrowEvent` con un disparador que no sea *none* ni un único mensaje (señal, escalamiento, enlace, compensación…), o con varios | `intermediateThrowEvent` | `intermediate throw event` | `evento intermedio de lanzamiento` |
| `bpmn:eventBasedGateway` que no sea exclusivo, sin instanciar y con cada flujo de salida hacia un evento de rama de tiempo o de mensaje: `instantiate="true"`, `eventGatewayType="Parallel"`, cualquier otro elemento de rama, o sin flujo de salida | `eventBasedGateway` | `event-based gateway` | `gateway basado en eventos` |
| `bpmn:complexGateway` | `complexGateway` | `complex gateway` | `gateway complejo` |
| `multiInstanceLoopCharacteristics` en un subproceso, o con un literal de `isSequential` distinto de `true`, `1`, `false` o `0` (en una tarea o call activity está en el perfil, §4.2) | `multiInstanceMarker` | `multi-instance marker` | `marcador de multi-instancia` |
| `standardLoopCharacteristics` en un subproceso embebido (en una tarea o call activity está en el perfil, §4.1) | `loopMarker` | `loop marker on the activity` | `marcador de bucle en la actividad` |
| `bpmn:transaction` | `transactionSubProcess` | `transaction subprocess` | `subproceso transaccional` |
| `bpmn:adHocSubProcess` | `adHocSubProcess` | `ad-hoc subprocess` | `subproceso ad-hoc` |
| `bpmn:subProcess` con `triggeredByEvent="true"` | `eventSubProcess` | `event subprocess` | `subproceso de eventos` |
| `bpmn:choreographyTask`, `bpmn:choreography`, `bpmn:globalChoreographyTask` | `choreographyDiagram` | `choreography diagram` | `diagrama de coreografía` |
| `bpmn:conversation`, `bpmn:callConversation`, `bpmn:subConversation` | `conversationDiagram` | `conversation diagram` | `diagrama de conversación` |
| `startQuantity` distinto de 1 | `startQuantity` | `startQuantity attribute other than 1` | ``atributo `startQuantity` distinto de 1`` |
| `completionQuantity` distinto de 1 | `completionQuantity` | `completionQuantity attribute other than 1` | ``atributo `completionQuantity` distinto de 1`` |
| `bpmn:endEvent` con un disparador que no sea *none*, mensaje ni `terminate` | `endEventTrigger` | `end event with that trigger` | `evento de fin con ese disparador` |
| `bpmn:startEvent` con un disparador que no sea *none*, mensaje ni `timer` | `startEventTrigger` | `start event with that trigger` | `evento de inicio con ese disparador` |

  El detalle que distingue cada fila del catálogo se conserva desde el parser; los fixtures que
  verifican el texto exacto de las 24 filas son parte de LILA-163. La fila 25 del catálogo,
  `outOfProfile` (`element outside the v1 profile` / `elemento fuera del perfil v1`), no la produce
  el parser: es el respaldo para las listas `unsupported` construidas a mano.

  Ejemplo literal del mensaje que emite `validate(ir)`, en `en` y en `es`:

  ```
  Boundary_3a1f (bpmn:boundaryEvent, "Vence el plazo"): event attached to an activity (boundary event) not supported by the simulator.
  ```

  ```
  Boundary_3a1f (bpmn:boundaryEvent, "Vence el plazo"): evento adjunto a actividad (boundary event) no soportado por el simulador.
  ```

- **R-NOSOP-3 — Un solo error por elemento, todos los elementos en una pasada.** `validate(ir)`
  no se detiene en el primero: devuelve la lista completa, ordenada por orden de aparición en el
  XML, para que el usuario arregle el archivo de una vez. *(prueba: LILA-021, LILA-163)*
- **R-NOSOP-4 — Nada de degradación silenciosa.** Un elemento no soportado nunca se convierte en
  `task` de duración 0 ni se “salta”. `simulate()` se niega a correr si `validate()` devolvió al
  menos un error. *(prueba: LILA-021, LILA-045)*
- **R-NOSOP-5 — Errores estructurales (mismo tratamiento, otros códigos):** flujo colgante
  (`E-FLUJO-COLGANTE`), id duplicado (`E-ID-DUPLICADO`), gateway sin salidas o sin entradas
  (`E-GATEWAY-SIN-ARISTAS`), nodo inalcanzable desde algún `start` (`E-INALCANZABLE`), proceso sin
  `start` (`E-SIN-START`), proceso sin `end` ni `terminate` (`E-SIN-END`). El texto de
  `E-GATEWAY-SIN-ARISTAS` y de `E-INALCANZABLE` nombra el nodo como `Nombre (id)`, o con el id solo
  cuando no tiene nombre, y `E-SIN-START`/`E-SIN-END` nombran igual el proceso; el campo `id` es
  siempre el id BPMN. El editor lista estos errores
  mientras se edita, con la misma validación que usa la corrida (#722).
  *(prueba: LILA-021, #722)*
- **R-NOSOP-6 — Lo que el lector XML descarta también es error.** `bpmn-moddle` no lanza cuando
  no puede leer una parte del archivo: la reporta como *warning* de `fromXML` y sigue. `parseBpmn`
  conserva esos avisos tal cual en `ir.source.warnings` (texto de moddle en una línea, más el id
  afectado y la propiedad rota cuando moddle los da) y `validate(ir)` los clasifica en dos, sin
  descartar ninguno:

  - **Error `E-PARSE-INCOMPLETO`** cuando el aviso implica que se perdió un nodo o un flujo **del
    proceso simulado**: un elemento entero que moddle tiró por `id` ilegal o duplicado
    (`unparsable content … nested error: illegal ID <X>` / `duplicate ID <X>`) y que sería nodo o
    flujo según el perfil de la sección 2, o una referencia sin resolver sobre una propiedad de
    topología (`bpmn:sourceRef`, `bpmn:targetRef`, `bpmn:attachedToRef`, `bpmn:flowNodeRef`).
    Texto exacto, en `en` y en `es`:

    ```
    {id}: the XML reader discarded model content, which was left incomplete: {aviso}.
    ```

    ```
    {id}: el lector XML descartó contenido del modelo, que quedó incompleto: {aviso}.
    ```

  - **Aviso `W-PARSE`** en todo lo demás: referencias sin resolver a construcciones que el perfil
    de la sección 2 ya ignora (`bpmn:messageRef`, `bpmn:dataStoreRef`, `bpmn:categoryValueRef`) y
    tipos que moddle no conoce (`unparsable content … unknown type <bpmn:LoopCounter>`, típico de
    los exports de Bizagi). También lo que se descarta de la capa de diagrama (`bpmndi:`, `di:`,
    `dc:`, `dd:`), lo que se descarta **fuera de todo `bpmn:process`** (`bpmn:message`,
    `bpmn:signal`, `bpmn:error`, `bpmn:category`, `bpmn:participant`, …) y los elementos que la
    sección 2 lee sin simular (`bpmn:dataObject*`, `bpmn:dataStore*`, `bpmn:textAnnotation`,
    `bpmn:association`, `bpmn:group`, `bpmn:documentation`, `bpmn:extensionElements`,
    `bpmn:laneSet`, `bpmn:lane`), aunque sea por id ilegal o duplicado: ninguno es nodo ni flujo
    del grafo de tokens, así que perderlos no quita ni un nodo ni un flujo (de `bpmn:lane` el IR
    solo se queda el nombre en `Node.lane`, que la CLI usa para mostrar). Texto exacto, en `en` y
    en `es`:

    ```
    {id}: XML reader notice, with no loss of nodes or flows: {aviso}.
    ```

    ```
    {id}: aviso del lector XML, sin pérdida de nodos ni flujos: {aviso}.
    ```

  - **Aviso `W-PARSE`, referencia a un flujo ausente**: una referencia sin resolver sobre
    `bpmn:incoming` o `bpmn:outgoing` no descarta nada por sí misma — el elemento nombra un flujo
    que no está en el modelo cargado, y el IR deriva `incoming`/`outgoing` de los flujos que sí
    existen. Si ese flujo se perdió, el error lo emite el aviso que lo descartó, no este. Texto
    exacto, en `en` y en `es`:

    ```
    {id}: the XML reader did not find a flow this element declares; the graph is built without it: {aviso}.
    ```

    ```
    {id}: el lector XML no encontró un flujo que este elemento declara; el grafo se construye sin él: {aviso}.
    ```

  - **Aviso `W-PARSE`, aviso de otro proceso**: los avisos son del archivo entero y el IR es de
    **un** proceso (los demás viajan en `ParseResult.ignoredProcessIds`). Lo que se descartó en
    otro `bpmn:process` no deja incompleto el que se simula, así que nunca aborta y el aviso dice
    de qué proceso viene. Texto exacto, en `en` y en `es`:

    ```
    {id}: XML reader notice in {proceso}, another process of the file that Lila does not simulate: {aviso}.
    ```

    ```
    {id}: aviso del lector XML en {proceso}, otro proceso del archivo que Lila no simula: {aviso}.
    ```

  - **Aviso `W-XOR-DEFAULT-ROTO`**: un `bpmn:default` que apunta a un flujo inexistente no
    descarta nada del grafo; solo se pierde la marca `isDefault`, y la sección 6 (R-XOR-1/R-XOR-2)
    reparte igual sin ella. Texto exacto, en `en` y en `es`:

    ```
    {id}: the declared default flow does not exist; the default-flow mark (`isDefault`) is ignored and the split follows the rules of a XOR without a default flow: {aviso}.
    ```

    ```
    {id}: el flujo por defecto declarado no existe; se ignora la marca de flujo por defecto (`isDefault`) y el reparto sigue las reglas de un XOR sin flujo por defecto: {aviso}.
    ```

  `{aviso}` es el mensaje de bpmn-moddle literal, aplanado a una sola línea. `{id}` es el id del
  elemento que moddle señala (o el que aparece dentro del mensaje) y, si no hay ninguno, el id del
  proceso; `{proceso}` es el id del `bpmn:process` donde ocurrió el aviso, que se ubica por la
  posición absoluta que da el propio aviso (`detected line: N column: C`) dentro de los tramos
  `<bpmn:process …>…</bpmn:process>` del archivo, de modo que un export minificado o con los
  atributos partidos en varias líneas se clasifica igual que uno indentado. Si un aviso no dice
  dónde ocurrió, se atribuye al proceso simulado: falla cerrado. Un modelo que perdió
  nodos o flujos del proceso simulado nunca valida en verde: `E-PARSE-INCOMPLETO` aborta y
  `lila validate` sale con 1. Los ids no NCName **no** entran aquí: `sanitizeIds` (R-DURA-4,
  LILA-017/020) los reescribe antes de llegar a moddle. *(prueba: LILA-185, LILA-196)*

---

## 4. Aplanado: subproceso embebido y call activity

- **R-PLAN-1 — Subproceso embebido, aplanado.** Un `bpmn:subProcess` embebido desaparece como nodo.
  Sus flujos entrantes se reconectan al `start` interno y los flujos salientes del subproceso
  cuelgan del `end` interno. Los nodos internos conservan su `id` y reciben `subprocessId` = id del
  subproceso que los contiene (el más interno si hay anidamiento). El aplanado es recursivo.
  *(prueba: LILA-019)*
- **R-PLAN-2 — Start y end internos son pass-through.** El `start` y el `end` de un subproceso
  aplanado no consumen tiempo, no consumen recursos y no cuentan como casos: reenvían el token.
  Con varios `end` internos, todos apuntan a las salidas del subproceso. *(prueba: LILA-019)*
- **R-PLAN-3 — El subproceso no tiene tiempo propio.** `elements[subProcessId].processingTime` (o
  `resources`, o `fixedCost`) es error `E-SUBPROC-PARAMETRO` citando el id: el tiempo del subproceso
  es la suma de lo que ocurre dentro. Las métricas por subproceso se agregan desde `subprocessId`.
  El lint lo caza aunque el subproceso ya no sea un nodo del IR: sus nodos citan de quién vienen
  (`ProcessIR.nodes[x].subprocessId`). **Límite conocido**: ese campo guarda solo el subproceso
  *inmediato*, así que con subprocesos anidados el lint reconoce el más interno; declarar
  parámetros en uno exterior sale hoy como `E-ELEMENTO-DESCONOCIDO`. Cerrarlo pide llevar la
  cadena completa al IR (`bpmn/parse.ts`), que es otro ticket. Cuando hay un evento adjunto a un
  subproceso, el IR ya lleva todos los subprocesos (`subprocesses`, §9 antes de R-BND-15), y
  entonces también se reconocen los exteriores.
  *(prueba: LILA-019, LILA-198)*
- **R-PLAN-4 — Call activity = tarea con tiempo global.** Un `bpmn:callActivity` se traduce a
  `task` y **no** se expande el proceso llamado, aunque esté en el archivo. Su duración es su
  `processingTime` y puede tener recursos y `fixedCost` como cualquier tarea. Es la regla de Bizagi
  para subprocesos reusables, y vale para toda call activity que R-PLAN-6 no expande.
  *(prueba: LILA-019)*
- **R-PLAN-5 — El aplanado no cambia los números.** Un proceso con subproceso embebido y el mismo
  proceso aplanado a mano producen el mismo `RunResult` salvo los ids de los nodos internos.
  *(prueba: LILA-019)*
- **R-PLAN-6 — Una call activity puede ejecutar el proceso al que llama.** Un `bpmn:callActivity`
  marcado con `lila:expand="true"` (`BPMN_EXTENSION.md`) cuyo `calledElement` es el id de proceso
  BPMN de otro proceso del mismo `.lila` ejecuta ese proceso en su lugar: se lee como un subproceso
  embebido con el id y el nombre de la call activity y los elementos de flujo del proceso llamado
  (sin sus carriles), y se aplana como tal (R-PLAN-1 a R-PLAN-3). Un proceso llamado una vez da por
  eso el mismo `RunResult` que el mismo proceso dibujado embebido con los mismos ids (R-PLAN-5). Los
  elementos conservan sus ids, salvo cuando el mismo proceso se expande en más de una call activity
  de la corrida o uno de sus ids ya está ocupado en ella: entonces cada id de esa copia se califica
  como `<idDeLaCallActivity>__<id>` (`ir.source.qualifiedIds` da el original), también en los
  resultados y en el event log. Un escenario da los parámetros de los elementos del proceso llamado
  bajo sus propios ids, una vez para todas las copias; una entrada bajo un id calificado vale solo
  para esa copia y gana a la compartida. La call activity misma no lleva ninguno
  (`E-SUBPROC-PARAMETRO`, como un subproceso embebido). Las llamadas se anidan; un proceso que se
  llama a sí mismo, directa o indirectamente, es `E-LLAMADA`, igual que un `calledElement` que no es
  otro proceso del proyecto y un marcador de bucle o multi-instancia en la call activity. Sin la
  marca, y para un `.bpmn` fuera de un `.lila`, vale R-PLAN-4.
  *(prueba: `packages/engine/test/call-expansion.test.ts`)*

### 4.1 Marcador de bucle estándar (ADR-033)

Un `bpmn:task` (cualquier variante) o `bpmn:callActivity` con `standardLoopCharacteristics` se
repite como dice el `elements[<tarea>].loop` del escenario: exactamente `count` iteraciones, u otra
iteración con `probability` tras cada una (`SCENARIO_FORMAT.md` § 2.5). Su nodo del IR lleva
`loop: { maximum? }`: `maximum` es el `loopMaximum` leído del literal en bruto del XML (como
`cancelActivity`, R-BND-10) cuando, sin espacios, es un literal entero decimal ≥ 1; ausente, `0`,
un signo, una fracción o cualquier otro texto significa sin tope (también un literal mayor que `Number.MAX_SAFE_INTEGER`, al que ninguna corrida llega: con `probability: 1` es `E-BUCLE-SIN-SALIDA` en vez de una corrida sin fin). `testBefore` y `loopCondition` se
leen y se ignoran, así que la primera iteración siempre corre: decide el escenario, como las
probabilidades sustituyen a `conditionExpression` (R-PERF-4). En un subproceso embebido el marcador
sigue siendo `E-NOSOP` con la construcción `loopMarker` (§3).

- **R-LOOP-1 — Cada iteración es una instancia de actividad.** La iteración 1 se habilita cuando
  llega el token. Cada iteración tiene su propio `activityInstanceId`, su propia solicitud de
  recurso encolada en orden FIFO por su propia habilitación (R-REC-3), su propia muestra de
  `processingTime` del stream de la tarea, su calendario (R-CAL-4/5) y su `fixedCost` al
  completarse. Las unidades se liberan al final de cada iteración, así que otro token puede
  tomarlas antes de la siguiente (no hay retención). *(prueba: #700)*
- **R-LOOP-2 — La decisión.** Al completarse la iteración `k`: si `k` es igual a `count` o a
  `maximum`, el token sale; si no, con `probability`, se sortea un uniforme `u` del stream derivado
  `<taskId>#loop` (ADR-033 § 1.3: un stream propio, sembrado como los de R-DET-2) y la siguiente iteración se habilita en el mismo instante si
  `u < p`. `count` nunca sortea, y no se sortea cuando un tope ya decide. La siguiente iteración
  se habilita con un evento nuevo del heap empujado en ese instante, así que `(t, seq)` (R-TOK-3)
  la ordena como a cualquier otra habilitación; no es una entrada nueva: no cuenta ningún flujo
  ni se vuelve a armar ningún evento de borde (R-LOOP-5). Con un evento de error adjunto a la
  tarea (#702), el error se decide primero: si dispara, el bucle termina y no se sortea `#loop`.
  `probability: 1` sin `maximum` es `E-BUCLE-SIN-SALIDA`, en el lint y en `core/` antes del primer
  evento. *(prueba: #700)*
- **R-LOOP-3 — Un token, un paso por los flujos.** El caso conserva un solo token en la tarea
  durante todo el bucle; sale por el primer flujo de salida tras la última iteración, así que los
  flujos de entrada y de salida cuentan una vez por entrada. *(prueba: #700)*
- **R-LOOP-4 — Resultados.** `elements[tarea].started`/`completed` cuentan iteraciones (las
  "Instances started/completed" de Bizagi); `processing`, `resourceWait`, `offHoursWait` y
  `queueLength` son por iteración; `fixedCostTotal = fixedCost × iteraciones completadas`. El event
  log tiene un grupo de filas por iteración. No se añade ningún campo de resultados ni se renombra
  ninguna columna. *(prueba: #700)*
- **R-LOOP-5 — Los eventos de borde cubren todo el bucle.** El bucle está abierto desde la
  habilitación de la iteración 1 hasta que sale el token, y eso es lo que comprueba R-BND-4. Un
  temporizador de borde se arma una vez por entrada, desde el `enabledAt` de la iteración 1
  (R-BND-2), antes que el `done` de la iteración, así que un empate interrumpe (R-BND-7).
  Interruptor, cierra la iteración en curso como `interrupted` (R-BND-5) y no corre ninguna
  iteración más; no interruptor, dispara a lo sumo una vez por entrada. Un evento de error adjunto
  (#702) sortea por iteración completada y, si hay error, no corre ninguna iteración más.
  *(prueba: #700)*
- **R-LOOP-6 — Terminate y parada.** La iteración abierta se trata como dicen R-EVT-6 y R-ARR-5; no
  corre ninguna iteración más. Las iteraciones de tiempo cero cuentan igual para el presupuesto de
  R-TOK-7. *(prueba: #700)*

Degradación: una tarea con el marcador y sin `loop` en el escenario corre exactamente una iteración,
como si no tuviera el marcador (mismos bytes), más el aviso `W-BUCLE-SIN-PARAMETROS` que nombra la
tarea cada vez que le llega un token (§17). Un escenario que no declara ningún `loop` no sortea
nada de `#loop`, así que conserva sus resultados bit a bit (R-DET-3).

### 4.2 Tarea multi-instancia (ADR-033)

Una tarea o call activity con `multiInstanceLoopCharacteristics` ejecuta `N` **instancias** por
cada entrada de un token: todas a la vez (paralela) o una tras otra (secuencial), y el token sale
cuando terminan todas. Bizagi no simula este marcador; Lila sí desde 1.0 por decisión del dueño
(ADR-033, `BIZAGI_PARITY.md`).

El nodo del IR es una `task` con `multiInstance: { sequential, cardinality? }`. `isSequential` se
lee del literal en bruto del XML, como `cancelActivity` (R-BND-10): ausente, `"false"` o `"0"` es
paralela, `"true"` o `"1"` secuencial, y cualquier otro literal es `E-NOSOP`
`multiInstanceMarker`. `cardinality` es el cuerpo de `loopCardinality` cuando, recortado, es un
literal entero decimal (`/^\d+$/`, `0` incluido); un signo (`"+3"`, `"-2"`), una expresión o un
cuerpo vacío lo dejan ausente. `completionCondition`, las entradas y salidas de datos y `behavior`
se ignoran. En un subproceso el marcador sigue siendo `E-NOSOP` (§3).

- **R-MI-1 — Sorteo de N.** `N` sale de `elements[<tarea>].instances`, una distribución
  (`SCENARIO_FORMAT.md` § 2.5), si el escenario la declara; si no, de `cardinality`; si no,
  `N = 1` (degradación, abajo). Con `instances` se toma una muestra `x` por entrada del flujo
  derivado `<taskId>#instances` (sembrado como en R-DET-2 con esa clave, ADR-033 § 1.3), antes
  de la duración de cualquier instancia, y `N = floor(max(0, x) + 0.5)` (redondeo hacia arriba en el medio). Con
  `cardinality` o el valor por omisión no se sortea nada. `N` no tiene tope: como `triggerCount`,
  un valor enorme cuesta lo que dice. R-TOK-7 sigue contando eventos, así que una entrada paralela
  cuyas instancias terminan todas en el mismo instante aborta con `E-LIMITE-SIN-AVANCE` cuando
  superan el presupuesto por caso. `instances` en cualquier
  elemento sin el marcador es `E-CAMPO-NO-APLICA`. *(prueba: #701)*
- **R-MI-2 — Paralela.** Las `N` instancias se habilitan en el instante de llegada en orden
  `1…N`. Cada una es una instancia de actividad con su propio `activityInstanceId` y su propia
  muestra de `processingTime` del flujo de la tarea, sorteadas en ese orden. Cada habilitación
  toma su propio lugar en la cola de recursos, en orden de instancia, así que las solicitudes
  comparten `enabledAt` y siguen totalmente ordenadas por `(enabledAt, seq)` (R-REC-3): no hay
  desempate nuevo. Compiten entre sí y con los demás tokens. *(prueba: #701)*
- **R-MI-3 — Secuencial.** La instancia 1 se habilita en el instante de llegada y la `k + 1` en el
  instante en que termina la `k`, después de que `k` suelte sus unidades, como una habilitación
  nueva: se forma detrás de las solicitudes que ya esperan. Cada duración se sortea al habilitar
  su instancia. *(prueba: #701)*
- **R-MI-4 — Fin.** El token sale por el primer flujo saliente, con sus marcas OR, en el instante
  en que termina la última instancia. Con `N = 0` sale en el mismo instante: sin instancias, sin
  filas, sin `started`, sin armar eventos de borde y sin sorteo de borde; los flujos sí cuentan.
  *(prueba: #701)*
- **R-MI-5 — Resultados.** `elements[tarea].started`/`completed` cuentan instancias ("Instances
  started/completed" de Bizagi); `processing`, `resourceWait`, `offHoursWait` y
  `queueLength` son por instancia, igual que las filas del log de eventos;
  `fixedCostTotal = fixedCost × instancias completadas`. El caso conserva un solo token en la
  tarea (R-TOK-2), así que los flujos de entrada y de salida cuentan una vez por entrada.
  Oráculos comprobados a mano, con una duración constante `d`: secuencial `N = 3` sin recursos
  tarda `3d`; paralela `N = 3` con una unidad tarda `3d`, con tres unidades `d`. *(prueba: #701)*
- **R-MI-6 — Eventos de borde, terminate y parada.** La actividad está abierta desde la entrada
  hasta que el token sale, y eso es lo que comprueba R-BND-4. Un temporizador de borde se arma una
  vez por entrada, desde el instante de entrada y antes del `done` de cualquier instancia, así que
  un plazo exactamente igual al trabajo interrumpe (R-BND-7). Si interrumpe, cierra todas las
  instancias abiertas como `interrupted` (suelta las unidades concedidas y retira las solicitudes
  en cola, R-BND-5) y las instancias secuenciales aún no habilitadas no se crean nunca; si no
  interrumpe, dispara a lo sumo una vez por entrada (R-BND-11). Un evento de error adjunto sortea
  por cada instancia completada (R-ERR-1); con error, todas las demás instancias abiertas se
  cierran como `interrupted`, no arranca ninguna más y el token sale una sola vez, por el evento
  adjunto (R-ERR-3). `terminate`, la parada y la cancelación de un subproceso que la contiene
  (R-BND-17) tratan cada instancia abierta como dicen R-EVT-6 y R-ARR-5, y las instancias
  restantes no corren nunca. *(prueba: #701)*
- **Degradación.** Ni `instances` ni un `loopCardinality` numérico: una instancia, exactamente como
  si el marcador no estuviera, más el aviso `W-MULTI-SIN-CARDINALIDAD` que cita la tarea, emitido
  cada vez que un token llega a ella y agregado como cualquier otro aviso (§17). Nunca un error y
  nunca variabilidad inventada (R-DEG-5).

---

## 5. Caso, tokens y reloj

- **R-TOK-1 — Reloj.** El tiempo de simulación es un `float64` en segundos desde `run.start`, que
  vale 0. Los instantes ISO del event log se derivan al exportar sumando segundos a `run.start`.
  *(prueba: LILA-037)*
- **R-TOK-2 — Un caso es un conjunto de tokens.** Un caso nace con un token en su `start`. Los
  gateways crean y destruyen tokens. El caso **termina** en el instante en que su número de tokens
  llega a 0 (o por `terminate`, §9). El `caseId` es un entero monótono por corrida, asignado en
  orden de llegada. *(prueba: LILA-026)*
- **R-TOK-3 — Orden de eventos.** El heap ordena por `(t, seq)` con `seq` monótono creciente
  asignado en el momento de insertar. A igual `t`, sale primero el evento insertado antes. No hay
  otro criterio de desempate en ninguna parte del motor. *(prueba: LILA-023, LILA-030)*
- **R-TOK-4 — Tránsito por flujos instantáneo.** Recorrer un `sequenceFlow` consume 0 segundos e
  incrementa `flows[id].count`. Los gateways consumen 0 segundos. *(prueba: LILA-028)*
- **R-TOK-5 — Instantes por token y tarea.** `enabled` = instante en que el token llega al nodo;
  `started` = instante en que empieza a consumirse la duración; `ended` = instante en que termina.
  Para nodos sin recurso ni calendario, `enabled = started`. *(prueba: LILA-033, LILA-036)*
- **R-TOK-6 — Identidad y lifecycle de actividad.** Cada entrada a una tarea o timer crea un
  `activityInstanceId` opaco y único dentro de la replicación, derivado de un contador. Todas las asignaciones de pools
  de esa ocurrencia comparten el id y los mismos instantes. Al cierre normal se emite
  `status = "completed"`; `terminate` emite `status = "terminated"`, un temporizador de borde
  interruptor emite `status = "interrupted"` (§9, R-BND-5), y la parada o cancelación
  emite `status = "inFlight"`. En los dos últimos, `startedAt = null` distingue una instancia que
  seguía en cola de una ya iniciada y `endedAt = null`; `observedUntil` fija el corte.
  *(decisión: ADR-025; prueba: LILA-033, LILA-037)*

- **R-TOK-7 — Trabajo sin avance temporal.** Cada caso puede procesar como máximo
  `max(100_000, 1_024 × (número de nodos IR + número de flujos IR))` eventos efectivos `enter`,
  `done` y `boundary` en un instante por réplica. El siguiente evento aborta la simulación
  con `E-LIMITE-SIN-AVANCE`, indicando nodo BPMN, caso, réplica con índice desde cero, instante
  en segundos y presupuesto. No cuentan eventos cancelados/obsoletos, llegadas ni cambios de
  capacidad. Cualquier instante representable estrictamente mayor reinicia el contador del
  caso, sin epsilon. También se protegen los casos de warmup. Los casos no comparten
  presupuesto: las llegadas simultáneas no agotan un límite global. Es un límite determinista
  de trabajo, no una prueba de ciclo infinito: un caso finito excepcionalmente costoso en un
  instante también puede superarlo. Revisa ciclos y tiempos de procesamiento. No introduce
  sorteos ni cambios de orden de eventos. *(test: #368)*

---

## 6. Gateway exclusivo (XOR) divergente

Sea un `xor` con salidas `f1…fn` en **orden de documento** (el orden de `bpmn:outgoing` en el XML,
conservado en `ir.nodes[g].outgoing`), y `p(fi)` el `probability` declarado en
`scenario.elements[fi]`.

- **R-XOR-1 — Sin probabilidades, reparto equitativo.** Si ningún `fi` declara `probability`, cada
  uno recibe `1/n` (el `isDefault` incluido). *(prueba: LILA-026)*
- **R-XOR-2 — El residuo va al flujo que falta.** Sea `S` la suma de las probabilidades declaradas
  y `U` el conjunto de flujos sin `probability`. Si `|U| = 1`, ese flujo recibe `max(0, 1 − S)`.
  Es el caso normal del `isDefault`: **el flujo `isDefault` recibe el residuo**. *(prueba: LILA-026)*
- **R-XOR-3 — Varios flujos sin probabilidad.** Si `|U| ≥ 2`, el residuo `max(0, 1 − S)` se reparte
  **por igual** entre ellos (el `isDefault` recibe la misma parte que los demás) y se emite aviso
  `W-XOR-RESIDUO-COMPARTIDO` citando el id del gateway y los ids de `U`. *(prueba: LILA-026,
  LILA-042)*
- **R-XOR-4 — Normalización con aviso.** Si tras R-XOR-1…3 la suma `T` de las probabilidades del
  gateway difiere de 1 en más de `1e-9`, todas se dividen entre `T` y se emite aviso
  `W-XOR-NORMALIZADA` con el id del gateway y el valor original de `T`. La simulación continúa con
  las probabilidades normalizadas. *(prueba: LILA-026, LILA-042)*
- **R-XOR-5 — Suma cero es error.** Si `T = 0` (todas declaradas en 0 y sin residuo), es error
  `E-XOR-SUMA-CERO` citando el gateway: no hay ruta posible. *(prueba: LILA-042)*
- **R-XOR-6 — Rango.** `probability` fuera de `[0, 1]` lo rechaza el lint de `validateScenario`
  (`E-PROB-RANGO`), no el motor. El esquema **no** acota el rango a propósito (LILA-198): si lo
  hiciera, el defecto saldría como un error genérico de zod, sin el código del catálogo.
  *(prueba: LILA-013, LILA-198)*
- **R-XOR-7 — Sorteo.** Se toma **un** uniforme `u ∈ [0,1)` del stream del **gateway** y se elige
  el primer `fi` tal que `u < Σ_{j≤i} p(fj)`, recorriendo en orden de documento. Por error de
  redondeo, si ningún `fi` cumple, se elige el último con `p > 0`. Un token, un sorteo, una salida.
  *(prueba: LILA-026, LILA-030)*
- **R-XOR-8 — `probability` solo en sequence flows.** `probability` en un nodo es error
  `E-PROB-EN-NODO`; en un flujo cuyo origen no es `xor` ni `or` es aviso `W-PROB-IGNORADA`.
  *(prueba: LILA-013, LILA-042, LILA-198)*

### 6.1 Ruteo condicionado al desenlace previo del caso (ADR-028)

Un flujo que sale de un XOR **divergente** puede declarar `conditions: [{ flowTaken, probability }]`
en vez de —o además de— su `probability` a secas. Es lo mínimo necesario para fusionar dos ramas
que estaban duplicadas solo para volver a distinguirlas más adelante (el par de rechazo del ejemplo
de la solicitud de servicio), sin introducir variables de caso ni un lenguaje de expresiones.

- **R-COND-1 — Probabilidad declarada efectiva.** Cuando un token llega a un XOR divergente, la
  probabilidad declarada de cada salida `fi` es la `probability` de la **primera** entrada de
  `conditions[fi]` cuyo `flowTaken` el caso ya recorrió. Si no coincide ninguna —o el flujo no
  declara `conditions`— es la `probability` a secas del flujo, que puede no existir.
  *(prueba: E22)*
- **R-COND-2 — Lo demás es R-XOR-1…5, sin cambios.** Ese vector efectivo, calculado **por caso**,
  pasa por el reparto equitativo, el residuo al único flujo sin declarar, el residuo compartido con
  `W-XOR-RESIDUO-COMPARTIDO`, la normalización con `W-XOR-NORMALIZADA` y el camino de la suma cero
  exactamente igual que las probabilidades declaradas. No hay una regla aparte para una compuerta
  condicionada. *(prueba: E22)*
- **R-COND-3 — «Recorrido» es un conjunto.** Un flujo está recorrido en cuanto **algún** token del
  caso se emitió por él (R-TOK-4), casos de warm-up incluidos. Es un conjunto, no un contador ni una
  pila: un bucle no lo reinicia y recorrer un flujo dos veces es igual que una. *(prueba: E22)*
- **R-COND-4 — Dónde se admite.** Solo en un sequence flow que sale de un XOR divergente: en un
  nodo sigue siendo el campo reservado de §15 (`E-RESERVADO`, con el texto de siempre) y en
  cualquier otro flujo es `E-CAMPO-NO-APLICA`. Un `flowTaken` que no es un flujo del modelo es
  `E-REF-DESCONOCIDA`; un `flowTaken` que no puede preceder al gateway —no se alcanza recorriendo
  el IR hacia atrás desde él— es aviso `W-COND-INALCANZABLE`: por ningún camino secuencial aplica
  la condición, pero una rama paralela (AND) sí puede recorrer el flujo, así que el aviso es una
  heurística. Una `probability` fuera de `[0, 1]` es `E-PROB-RANGO`, como cualquier otra (R-XOR-6).
  *(prueba: E22)*
- **R-COND-5 — Un sorteo, el mismo stream.** La compuerta sigue sacando un **único** uniforme de su
  propio stream (R-XOR-7); `conditions` cambia los pesos, nunca cuántos números aleatorios se
  consumen. Un escenario que no declara `conditions` da, por tanto, resultados idénticos bit a bit
  a los de antes de ADR-028. *(prueba: E22, golden)*

---

## 7. Gateway inclusivo (OR)

- **R-OR-1 — Fork: probabilidades independientes.** En un `or` divergente, cada salida `fi` se
  sortea **de forma independiente** con su propia `p(fi)`: un uniforme por salida, tomados del
  stream del gateway en orden de documento. No se normaliza: la suma puede ser cualquier valor en
  `[0, n]`. *(prueba: LILA-026)*
- **R-OR-2 — Salida sin `probability` en un OR vale 1.** Un `or` sin ninguna probabilidad declarada
  se comporta como un `and` fork (todas las ramas). Se emite aviso `W-OR-SIN-PROBABILIDAD` la
  primera vez. *(prueba: LILA-026)* Cuando algunas salidas declaran `probability` y otras no, el
  lint de escenario (`scenario.ts`, no `core/`) emite `W-OR-PROB-PARCIAL` por cada flujo sin
  declarar, nombrando el gateway: el flujo se toma igual, pero quien declaró unas probabilidades
  casi nunca quiere dejar otras siempre activas. Un `or` con todas las salidas declaradas, o
  ninguna, no tiene nada parcial y no recibe `W-OR-PROB-PARCIAL`. *(prueba: #398)*
- **R-OR-3 — Al menos una salida.** Si los `n` sorteos fallan, se activa el flujo `isDefault`; si no
  hay `isDefault`, el de mayor `p`, con desempate por orden de documento. Se cuenta y se reporta
  aviso `W-OR-VACIO` con el id del gateway y el número de veces que ocurrió. *(prueba: LILA-026)*
- **R-OR-4 — Registro de activación.** Al activar `k` salidas, el fork registra
  `(caso, forkId, activationId, k)` con `activationId` monótono, y **marca cada token emitido** con
  ese `activationId`. Los tokens hijos heredan la marca al pasar por gateways posteriores; un token
  puede llevar varias marcas apiladas (forks OR anidados: se apilan y se desapilan en orden LIFO).
  *(prueba: LILA-026)*
- **R-OR-5 — Join: espera a los del fork emparejado.** Un `or` convergente cuenta los tokens que
  llegan por `(caso, activationId)` de la marca más reciente y dispara cuando ha recibido `k`
  tokens, emitiendo **un** token por su salida y desapilando la marca. Es la semántica práctica de
  Bizagi/Prosimos y se documenta como **simplificación**: el motor no evalúa alcanzabilidad
  estructural (la semántica OR-join completa del estándar BPMN) porque sin condiciones evaluables no
  aporta nada. *(prueba: LILA-026)*
- **R-OR-6 — Join sin fork emparejado = mezcla.** Si un token llega a un `or` convergente sin marca
  activa (por ejemplo, viene de un `xor`, o el fork está fuera del ciclo), el join se comporta como
  pass-through: cada token sale inmediatamente. Se emite aviso `W-OR-JOIN-SIN-FORK` con el id del
  join. *(prueba: LILA-026)*
- **R-OR-7 — Reinicio por loop.** El contador de un `or` join vive en `(caso, activationId)`: una
  nueva vuelta del ciclo genera un `activationId` nuevo, así que el contador de la vuelta anterior
  no interfiere. *(prueba: LILA-026)*
- **R-OR-8 — Tokens huérfanos al parar.** Los tokens que quedan esperando en un join cuando la
  corrida termina cuentan como caso `inFlight` y disparan aviso `W-JOIN-BLOQUEADO` con el id del
  join y el número de casos afectados. *(prueba: LILA-026, LILA-028)*

---

## 8. Gateway paralelo (AND)

- **R-AND-1 — Fork.** Un `and` divergente emite **un token por cada salida**, todos en el mismo
  instante, sin sorteo. `probability` en las salidas de un `and` es aviso `W-PROB-IGNORADA`.
  *(prueba: LILA-026)*
- **R-AND-2 — Join por contador `(caso, join)`.** Un `and` convergente mantiene un contador por
  pareja `(caso, joinId)`. Cada token que llega lo incrementa y se consume. Cuando el contador
  alcanza el número de **flujos entrantes** del join en el IR, se emite un token por la salida y el
  contador **se reinicia a 0**. *(prueba: LILA-026)*
- **R-AND-3 — Loops.** El reinicio de R-AND-2 es lo que hace correcto el comportamiento en ciclos:
  la segunda vuelta vuelve a contar desde 0 y no dispara con tokens de la vuelta anterior. No hay
  “memoria” entre vueltas ni por rama. *(prueba: LILA-026)*
- **R-AND-4 — El AND join no distingue por rama.** Dos tokens que llegan por la misma rama entrante
  (posible en modelos mal formados con ciclos) cuentan como dos. El motor no lo corrige; si al
  terminar la corrida quedan contadores parciales, aplica `W-JOIN-BLOQUEADO`. *(prueba: LILA-026)*
- **R-AND-5 — Duración de la sección paralela.** Con ramas de duración determinista, la sección
  `fork → ramas → join` dura exactamente el máximo de las ramas (no hay costo de sincronización).
  *(prueba: LILA-026)*
- **R-AND-6 — Join con una sola entrada.** Un `and` con una entrada y una salida es pass-through.
  *(prueba: LILA-026)*

---

## 9. Timer, end y terminate

- **R-EVT-1 — Timer = retardo sin recurso.** Un `timer` retiene el token durante
  `elements[id].processingTime` segundos y lo suelta por su única salida. **No consume recursos.**
  Declarar `resources` en un `timer` es error `E-TIMER-RECURSO` citando el id.
  *(prueba: LILA-026, LILA-198)*
- **R-EVT-2 — Timer sin tiempo.** Un `timer` sin `processingTime` retarda 0 segundos y produce aviso
  `W-TIMER-SIN-TIEMPO`. *(prueba: LILA-026)*
- **R-EVT-3 — El timer corre 24×7 salvo que declare calendario.** Por defecto el retardo del timer
  transcurre en tiempo de reloj (un plazo legal corre también de noche). Si el elemento declara
  `elements[id].calendar`, el retardo consume solo tiempo abierto y el tiempo cerrado se acumula en
  `offHoursWait`. *(prueba: LILA-041)*
- **R-EVT-4 — End consume el token.** Un `end` consume el token que llega y no hace nada más. El
  caso se marca `completed` cuando **su número de tokens llega a 0**, no cuando el primer token toca
  un `end`. Un modelo con AND fork y dos `end` termina el caso al llegar el segundo token.
  *(prueba: LILA-026, LILA-028)*
- **R-EVT-5 — Terminate mata el caso.** Un `terminate` destruye **todos** los tokens del caso, sus
  contadores de join y sus marcas de activación OR, cancela sus eventos futuros y **libera de
  inmediato los recursos que el caso tuviera ocupados**, cargando el costo por hora hasta ese
  instante. El caso cuenta como `completed` con `endedAt` = ese instante. `terminate` **no** afecta
  a otros casos ni detiene la corrida. Los `done` pendientes de las actividades que mató se consumen
  sin adelantar el reloj, como en R-BND-9. *(prueba: LILA-026, #345)*
- **R-EVT-6 — Tareas en curso al morir el caso.** La tarea interrumpida por `terminate` cuenta como
  `started` y no como `completed` en su elemento; no aporta a las estadísticas de `processing`.
  *(prueba: LILA-026, LILA-028)*
- **R-BND-1 — Temporizador de borde interruptor.** Un `bpmn:boundaryEvent` con exactamente un
  `timerEventDefinition`, interruptor (`cancelActivity` ausente o `true`), adjunto a una tarea
  soportada —o, desde ADR-033, a un subproceso embebido (R-BND-15…19)— y con al menos un flujo de
  salida, entra al perfil como nodo `timer` con `attachedTo` = el id del host y **sin**
  `incoming`: su token lo crea el host, no un flujo. Es alcanzable exactamente cuando lo es su
  host, así que nunca es `E-INALCANZABLE` por sí solo. Cualquier otro boundary event, salvo el
  evento de error interruptor de §9.3, sigue siendo `E-NOSOP` con la construcción `boundaryEvent`
  (§3). *(prueba: #81)*
- **R-BND-2 — El plazo cuenta desde que se habilita el host.** Se mide desde el `enabledAt` de la
  actividad host, no desde que consigue sus recursos: un token que espera en la cola de un pool
  ocupado ya está consumiendo su plazo. *(prueba: #81)*
- **R-BND-3 — Tiempo de reloj y flujo de aleatorios propio.** El retardo transcurre 24×7 salvo que
  el borde declare `elements[id].calendar`, igual que cualquier otro timer (R-EVT-3). Se muestrea
  del flujo del id **del propio borde**, así que añadir un borde no desplaza los sorteos de
  ningún otro elemento (§16). *(prueba: #81)*
- **R-BND-4 — Solo dispara mientras la actividad host siga abierta.** Si el host ya completó, lo
  mató un `terminate` o lo cortó la parada de la corrida, el evento de vencimiento se descarta al
  salir del heap. *(prueba: #81)*
- **R-BND-5 — Qué le hace el vencimiento al host.** La actividad host se cierra con
  `status = "interrupted"`, `endedAt = null` y `observedUntil` = el instante del corte; su
  solicitud de recurso se libera si estaba concedida y se retira si seguía en cola, cobrando el
  costo por hora hasta ese instante; el `fixedCost` del elemento **no** se cobra, porque solo lo
  cobra una actividad completada (§13). El host cuenta `started` y nunca `completed`, igual que
  con `terminate` (R-EVT-6). *(prueba: #81)*
- **R-BND-6 — El token sigue por el borde.** El borde cuenta un `started` y un `completed` en el
  mismo instante (no consume tiempo, como un gateway) y el token sale por su primer flujo de
  salida con las marcas de activación OR que traía el token del host, de modo que un OR join
  aguas abajo sigue cerrando. El borde **no** emite fila propia en el event log. *(prueba: #81)*
- **R-BND-7 — Empate: gana la interrupción.** El evento de vencimiento se encola **antes** que el
  `done` del host, así que con instantes iguales `(t, seq)` (R-TOK-3) saca primero al borde: un
  plazo exactamente igual a la duración de la tarea la interrumpe. *(prueba: #81)*
- **R-BND-8 — Un borde sin tiempo nunca vence.** Un borde sin `processingTime` no agenda nada y
  produce el aviso `W-BORDE-SIN-TIEMPO`, citando el borde y su host. *(prueba: #81)*
- **R-BND-9 — Un vencimiento muerto no mueve el reloj.** Un evento de vencimiento cuya actividad
  ya está cerrada se consume sin adelantar el reloj, así que una corrida sin `run.duration` no se
  estira hasta un plazo que nunca iba a vencer (R-ARR-3). El `done` del propio host, que queda
  pendiente tras la interrupción, se consume igual. *(prueba: #81, #345)*
- **R-BND-10 — Temporizador de borde no interruptor.** El mismo boundary event de R-BND-1 pero
  con `cancelActivity="false"`: exactamente un `timerEventDefinition`, adjunto a una tarea
  soportada y con al menos un flujo de salida. Solo se lee el léxico propio de `xsd:boolean`, y
  del texto del XML: `cancelActivity` ausente, `"true"` o `"1"` interrumpe, `"false"` o `"0"` no
  interrumpe, y cualquier otro literal (`"TRUE"`, `""`, una errata) no está soportado y sigue
  siendo `E-NOSOP` con construcción `boundaryEvent` (§3). Entra al perfil como el mismo nodo `timer` con
  `attachedTo` y sin `incoming`, marcado `interrupting: false` (ausente es interruptor, que es el
  valor por omisión de `cancelActivity` en BPMN). R-BND-2 (el plazo cuenta desde el `enabledAt`
  del host), R-BND-3 (tiempo de reloj y flujo de aleatorios propio), R-BND-4 (solo dispara
  mientras la actividad host siga abierta), R-BND-8 (sin `processingTime` no dispara) y R-BND-9
  (un vencimiento muerto no mueve el reloj) valen palabra por palabra. Se agenda un plazo por
  ocurrencia del host, así que el borde dispara **como máximo una vez** por ocurrencia y nunca se
  repite: un temporizador de borde cíclico no está en el perfil. *(prueba: #81)*
- **R-BND-11 — El host sigue corriendo; el vencimiento añade un token.** El vencimiento no toca
  al host: su actividad no se cierra, conserva su asignación de recursos, completa a su hora y
  cuenta `completed` con `status = "completed"` — no hay fila `interrupted`. Lo que hace el
  vencimiento es meter en el caso un token **nuevo**, que sale por el primer flujo saliente del
  borde. El borde se comporta igual que en R-BND-6: un `started` y un `completed` en el mismo
  instante, y ni una fila propia en el event log. *(prueba: #81)*
- **R-BND-12 — El token nuevo no lleva marcas de activación OR.** A diferencia de R-BND-6, donde
  el token del borde *es* el del host y hereda sus marcas, aquí el host conserva su token y sus
  marcas. El token que crea el borde no lo activó ningún fork, así que nace con la pila de marcas
  vacía: un OR join aguas abajo sigue esperando exactamente los `k` tokens que activó su fork
  (R-OR-5) y sigue cerrando, y el token nuevo que llegue a ese join es una mezcla (R-OR-6, aviso
  `W-OR-JOIN-SIN-FORK`). Copiar las marcas del host haría que el join contase `k + 1` tokens de
  una misma activación y se bloquearía. *(prueba: #81)*
- **R-BND-13 — Empate en el instante exacto del fin del host: el borde dispara.** Exactamente la
  regla de R-BND-7 y el mismo mecanismo: el evento de vencimiento se encola **antes** que el
  `done` del host, así que con instantes iguales `(t, seq)` (R-TOK-3) saca primero al borde, que
  todavía encuentra abierta la actividad host. Un plazo exactamente igual a la duración de la
  tarea dispara, por tanto, y el host completa en ese mismo instante. *(prueba: #81)*
- **R-BND-14 — Más tokens a la vez, un solo caso.** Un vencimiento sube el número de tokens vivos
  del caso, así que el caso no termina cuando el primer token toca un `end`: termina cuando se
  queda sin tokens (R-EVT-4). Las dos ramas tienen que llegar a un `end` para que el caso cierre;
  el caso se cuenta **una** vez y su desenlace (`process.byEndEvent`) se atribuye al `end` que
  consumió el **último** token. Los joins AND y OR no cambian: un AND join sigue esperando un
  token por flujo entrante (R-AND-2) —que es como la rama del borde se reincorpora a la del
  host— y un OR join cuenta por marca de activación (R-OR-5, R-BND-12). Un token que siga
  viajando al parar la corrida deja el caso `inFlight`, como cualquier otro token (R-OR-8,
  R-AND-4). *(prueba: #81)*

Las cinco reglas siguientes ponen el mismo temporizador de borde sobre un subproceso embebido
(ADR-033 § 6). El subproceso se aplana (§4) y no es un nodo, así que el borde es un `timer` con
`attachedTo` = el id del subproceso, y el IR gana `subprocesses`: para cada subproceso embebido del
proceso, su `parent` y sus flujos de entrada y de salida. Un flujo **entra** a un subproceso cuando
su destino está dentro y su origen no, y **sale** de él al revés; un nodo está dentro de un
subproceso cuando su `subprocessId` es ese subproceso o uno anidado en él. Un mismo flujo puede
salir de varios subprocesos anidados, o entrar a varios, a la vez: se sale primero del más interno
y se entra primero al más externo, y un flujo que sale de un subproceso y entra al siguiente (dos
seguidos) sale primero. `subprocesses` solo se escribe cuando hay un evento adjunto (de tiempo o de
error, §9.3) sobre un subproceso, así que cualquier otro IR, y cualquier resultado, queda como
estaba. Un borde sobre un subproceso sin flujo de entrada o sin flujo de salida sigue siendo
`E-NOSOP` `boundaryEvent` (§3), junto con sus flujos de salida.

- **R-BND-15 — La instancia del subproceso.** Por caso: una instancia se abre cuando un token del
  caso cruza un flujo de entrada mientras el caso no tiene ninguna instancia abierta de ese
  subproceso; un token que cruza uno mientras está abierta se une a ella. Sigue abierta mientras
  quede al menos un token del caso dentro —en un nodo de dentro, retenido por una actividad o un
  join de dentro, o viajando por un flujo cuyo destino está dentro— y se cierra cuando el último
  sale por un flujo de salida (o se consume dentro), o cuando el caso muere. *(prueba: #702)*
- **R-BND-16 — El plazo.** Se arma al abrirse la instancia, con una muestra de `processingTime` del
  flujo de aleatorios propio del borde, 24×7 salvo que el borde declare `calendar` (R-BND-3), y solo
  vence mientras esa instancia siga abierta (R-BND-4); un plazo muerto no mueve el reloj (R-BND-9).
  Su evento se encola en la apertura, antes de la habilitación del token que la abrió, así que un
  plazo exactamente igual al trabajo de dentro vence (R-BND-7, R-BND-13). *(prueba: #702)*
- **R-BND-17 — Interruptor: se cancela todo lo de dentro.** En el instante del vencimiento se
  cancela todo lo del caso que esté dentro del subproceso: toda instancia de actividad abierta se
  cierra `interrupted` con la contabilidad de R-BND-5 (unidades concedidas liberadas y solicitudes
  en cola retiradas, costo por hora hasta ese instante, sin `fixedCost`, `started` sin
  `completed`); las habilitaciones pendientes de nodos de dentro se descartan; los contadores de
  los joins AND/OR y los gateways basados en eventos bloqueados de dentro se descartan; las
  instancias de subprocesos anidados se cierran y sus plazos se descartan. El caso pierde esos
  tokens, y un token sale por el primer flujo de salida del borde con las marcas OR del token que
  abrió la instancia. El tiempo ocupado de cada fila acaba en su `observedUntil`, así que nada se
  cuenta dos veces ni en costos ni en utilización. *(prueba: #702)*
- **R-BND-18 — No interruptor.** Vence a lo sumo una vez por instancia y añade un token sin marcas
  OR (R-BND-11, R-BND-12); el subproceso sigue corriendo y el caso termina con su último token
  (R-BND-14). *(prueba: #702)*
- **R-BND-19 — Resultados.** Como en R-BND-6: el borde cuenta un `started` y un `completed` por
  vencimiento y no emite fila; las instancias canceladas conservan sus propias filas con `status =
  "interrupted"`. `elements[<subproceso>]` sigue sin admitir parámetros (`E-SUBPROC-PARAMETRO`,
  R-PLAN-3); el borde es su propio id. Sin `processingTime` en el borde nunca vence, con
  `W-BORDE-SIN-TIEMPO` nombrando al subproceso como host (R-BND-8). *(prueba: #702)*

### 9.1 Gateway basado en eventos

El gateway que espera a lo que pase primero. Bizagi lo simula dándole un tiempo a cada evento
intermedio que sigue al gateway y dejando que gane el primero que vence; lo único que deja fuera es
el gateway seguido de eventos intermedios *none* o de tareas
(help.bizagi.com/platform/en/simulation_in_bizagi.htm). Lila sigue esa convención, que es lo que
hace simulable la construcción sin mensajes, señales ni bus de eventos.

- **R-EVG-1 — Gateway basado en eventos dentro del perfil.** Un `bpmn:eventBasedGateway` entra al
  perfil cuando se cumplen las tres cosas: es **exclusivo** (`eventGatewayType` ausente o
  `"Exclusive"`), **no** instancia el proceso (`instantiate` ausente, `"false"` o `"0"`) y **cada**
  uno de sus flujos de salida va a un **evento de rama**: un `bpmn:intermediateCatchEvent` con
  exactamente un disparador, `timerEventDefinition` o `messageEventDefinition`, exactamente un
  flujo entrante —el del gateway— y exactamente un flujo de salida. El gateway es entonces un nodo
  `eventGateway` y cada evento de rama un nodo `timer` (§2). Como con `cancelActivity` en R-BND-10,
  de `instantiate` solo se lee el espacio léxico de `xsd:boolean` y directamente del texto del XML,
  así que `"true"` y `"1"` instancian y cualquier otro literal (`"TRUE"`, `""`, una errata) no está
  soportado. La regla es todo o nada: una rama que sea otra cosa —una tarea, un evento intermedio
  *none*/de señal/condicional, otro gateway, un subproceso— deja fuera al gateway **entero** con
  `E-NOSOP` y construcción `eventBasedGateway` (§3), y cada elemento de la rama conserva su propia
  fila del catálogo. El flujo entrante único es lo que hace que una rama sea una rama y nada más:
  solo se alcanza a través de su gateway, así que ningún token puede entrar en ella como en un
  timer suelto. Un evento intermedio de captura de mensaje suelto también es un retardo
  (R-MSG-3); uno que no sea ninguna de las dos cosas se queda en `E-NOSOP` (§3). *(prueba: #81)*
- **R-EVG-2 — Cada rama es un retardo con su propio tiempo.** El retardo de un evento de rama es
  `elements[<id del evento>].processingTime`, el mismo campo que usa un timer intermedio
  (R-EVT-1), y transcurre 24×7 salvo que el evento declare `elements[<id del evento>].calendar`
  (R-EVT-3). Una rama de **mensaje** se modela por tanto como una espera de ese tiempo: es la
  convención de Bizagi, y Lila no simula el mensaje en sí —no hay emisor, ni correlación, ni cola
  de mensajes—. Una rama no consume recursos: declarar `resources` en ella es `E-TIMER-RECURSO`,
  igual que en cualquier otro timer. *(prueba: #81)*
- **R-EVG-3 — Todas las ramas se arman a la vez y solo la ganadora deja rastro.** Cuando el token
  llega al gateway se arman **todas** las ramas en ese mismo instante, cada una con un retardo
  sorteado del flujo de aleatorios de **su propio** id (R-DET-2), así que añadir o quitar una rama
  no mueve los sorteos de ningún otro elemento (§16). Gana la rama cuyo instante de disparo sea el
  más temprano: su token sigue por el flujo de salida de ese evento y las demás ramas se descartan
  sin `started`, sin `completed`, sin fila del event log y sin conteo de flujo. El gateway cuenta
  un `started` y un `completed` en el instante en que le llega el token, como cualquier otro
  gateway, y no emite fila. La ganadora cuenta un `started` al armarse y un `completed` al
  disparar, y emite la fila del event log de cualquier otro timer (`enabledAt` = `startedAt` = el
  instante del gateway, `endedAt` = el disparo, sin recurso). El número de tokens del caso no
  cambia: entra uno, sale uno. Una `probability` en los flujos de salida del gateway, incluido `0`,
  se ignora y produce `W-PROB-IGNORADA`, citando el flujo y el gateway: lo que enruta el token es
  la carrera, nunca un sorteo (al contrario que en R-XOR-1). La ausencia de `probability` no
  produce este aviso. *(prueba: #81, #369)*
- **R-EVG-4 — La carrera es de instantes, y el empate lo gana el primer flujo.** Lo que se compara
  es el instante en que **dispararía** cada rama, no el retardo en bruto, así que una rama con su
  propio calendario corre en el mismo reloj que las demás. Con dos instantes iguales gana la rama
  que aparece primero en el `outgoing` del gateway, que es el orden en que sus flujos aparecen en
  el documento: el mismo desempate explícito por orden de inserción que `(t, seq)` en R-TOK-3, y
  nunca un sorteo. *(prueba: #81)*
- **R-EVG-5 — Una rama sin tiempo nunca dispara.** Un evento de rama sin `processingTime` no tiene
  retardo que vencer, así que queda fuera de la carrera y produce el aviso `W-TIMER-SIN-TIEMPO`
  (el código que ya tenía un timer intermedio sin tiempo, con el texto de la rama: nunca dispara,
  en vez de retardar 0 segundos), citando al evento y a su gateway. Las ramas que sí tienen tiempo
  corren como siempre. *(prueba: #81)*
- **R-EVG-6 — Sin ninguna rama que pueda disparar, el token se queda en el gateway.** Si **ninguna**
  rama del gateway declara `processingTime`, nada puede vencer y el token se queda ahí: el caso no
  llega a ningún `end` y cuenta como `inFlight` al parar, como cualquier otro token que siga
  viajando (R-OR-8). No es un error, así que una corrida que solo valida rutas (sin tiempos en
  ninguna parte, R-DEG-3) sigue corriendo; al cerrar la replicación, el aviso `W-JOIN-BLOQUEADO`
  —el código del token que quedó esperando— cita al **gateway** y cuántos casos retuvo.
  *(prueba: #81)*
- **R-EVG-7 — Una carrera por pasada.** Entre pasadas no se guarda nada: un gateway dentro de un
  bucle vuelve a armar sus ramas, con un sorteo nuevo por rama, cada vez que le llega un token, y
  las carreras de dos pasadas distintas (o de dos casos distintos) no comparten más que los flujos
  de aleatorios de los que sortean. *(prueba: #81)*

### 9.2 Eventos de mensaje y de lanzamiento (ADR-033)

Los archivos de Bizagi usan eventos de inicio y de fin de mensaje, y eventos intermedios de
lanzamiento como hitos. Lila los simula sin simular el mensaje: no hay emisor, ni correlación, ni
cola, y los message flows siguen sin llevar tokens (R-PERF-3). Los eventos de señal y de
escalamiento siguen fuera del perfil (§3, #639).

- **R-MSG-1 — Un inicio de mensaje es un inicio.** Un `bpmn:startEvent` con exactamente un
  `messageEventDefinition`, en línea o por `eventDefinitionRef`, es un `start`: un generador de
  casos con los mismos campos (`interTriggerTimer`, `triggerCount`, `calendar`), su propio flujo de
  aleatorios y los mismos avisos que un inicio *none* (§10). Dentro de un subproceso embebido se
  aplana exactamente como un inicio interno *none* (R-PLAN-1, R-PLAN-2). *(prueba: #698)*
- **R-MSG-2 — Un fin de mensaje es un fin.** Un `bpmn:endEvent` con exactamente un
  `messageEventDefinition` es un `end`: consume el token (R-EVT-4) y tiene su propia entrada en
  `process.byEndEvent`. *(prueba: #698)*
- **R-MSG-3 — Un evento de captura de mensaje suelto es una espera.** Un
  `bpmn:intermediateCatchEvent` con exactamente un `messageEventDefinition`, exactamente un flujo
  de entrada y exactamente uno de salida, y sin event-based gateway delante, es un nodo `timer`:
  retiene el token `elements[id].processingTime`, 24×7 salvo que declare un `calendar`, sin
  recurso, igual que un temporizador intermedio (R-EVT-1…3) y que la rama de mensaje de R-EVG-2.
  El mensaje en sí no se simula: el tiempo representa lo que tarda la otra parte en enviarlo. Un
  evento de captura al que apunta un event-based gateway lo decide solo R-EVG-1, así que un
  gateway fuera del perfil deja fuera también a sus ramas. El mismo diagrama dibujado con este
  evento o con un temporizador intermedio, con los mismos ids y tiempos, da resultados idénticos
  byte a byte. *(prueba: `message-catch-event.test.ts`)*
- **R-THR-1 — Un evento intermedio de lanzamiento es un hito.** Un `bpmn:intermediateThrowEvent`
  sin disparador, o con exactamente un `messageEventDefinition`, es un nodo `throw`. Un token que
  llega cuenta un `started` y un `completed` y sale en el mismo instante por su primer flujo de
  salida, con sus marcas OR. No consume tiempo, no ocupa recursos, no sortea ningún aleatorio y no
  emite fila en el log de eventos. Cualquier otro disparador, o varios, sigue siendo `E-NOSOP` con
  la construcción `intermediateThrowEvent` (§3). *(prueba: #698)*
- **R-THR-2 — Un evento de lanzamiento no tiene campos propios.** `resources` sobre él es
  `E-CAMPO-NO-APLICA` (R-REC-10), y también `interTriggerTimer` y `triggerCount` (R5 de
  `SCENARIO_FORMAT.md`). `processingTime`, `calendar` y `fixedCost` se aceptan y no cambian nada,
  como en un evento de fin: el lanzamiento no consume tiempo, y su `fixedCost` no cobra nada porque
  solo las filas de una actividad llevan `elementCost` (R-COST-3). El panel Simular no ofrece
  ningún campo en él. *(prueba: #698)*
- **R-THR-3 — Los mismos números con eventos de mensaje o *none*.** Un evento de lanzamiento no
  sortea nada, así que no mueve el flujo de ningún otro elemento (§16). El mismo diagrama dibujado
  con eventos de mensaje o *none*, con los mismos ids y referencias de mensaje que se resuelven (un
  `messageRef` sin resolver añade un aviso `W-PARSE`, R-NOSOP-6), da resultados idénticos byte a
  byte. Quitar un evento de lanzamiento de una secuencia (unir sus dos flujos en uno) no siempre es
  neutro: su salto de más añade un evento, que cambia el `seq` de los eventos posteriores del mismo
  instante (R-TOK-3). Si otro token llega al mismo elemento, cola o join en ese instante exacto,
  los dos pueden intercambiar su lugar, y con él qué caso recibe qué sorteo del flujo de ese
  elemento; sin ese empate todo otro número queda igual. *(prueba: #698)*

### 9.3 Evento de error adjunto (ADR-033)

Lila no simula errores lanzados, códigos de error ni eventos de fin de error: el error es una
probabilidad en el borde, que se sortea cuando termina el trabajo del host. Un `bpmn:boundaryEvent`
interruptor con exactamente un `errorEventDefinition` (con o sin `errorRef`), adjunto a una tarea
soportada o a un subproceso embebido con flujo de entrada y de salida (§9, antes de R-BND-15), con
al menos un flujo de salida y ninguno de entrada, es un nodo `errorBoundary` con `attachedTo` = el
host. Es alcanzable exactamente cuando lo es su host. Cualquier otra cosa (no interruptor, otro
literal de `cancelActivity`, sin flujo de salida) sigue siendo `E-NOSOP` `boundaryEvent` (§3).

Su campo del escenario es `elements[<borde>].errorProbability`, un número en `[0, 1]`
(`E-PROB-RANGO`); en cualquier otro elemento es `E-CAMPO-NO-APLICA`. Los valores declarados en los
bordes de error de un mismo host suman como mucho 1 (`E-PROB-ERROR-SUMA` por encima de `1 + 1e-9`,
desde el lint y otra vez desde `core/` antes del primer evento). `resources` en el borde es
`E-CAMPO-NO-APLICA` (R-REC-10); `processingTime`, `calendar` y `fixedCost` se aceptan y no cambian
nada, como en un evento de lanzamiento (R-THR-2); `W-ELEMENTO-SIN-PARAMETROS` no se le aplica.

- **R-ERR-1 — Cuándo se decide el error.** Con una tarea como host, en cada **terminación** de una
  de sus instancias de actividad; una instancia interrumpida, terminada o todavía en curso no decide
  nada. Con un subproceso como host, cada vez que un token del caso sale de él por un flujo de
  salida. *(prueba: #702)*
- **R-ERR-2 — Un sorteo por decisión.** Si al menos uno de los bordes de error del host declara
  `errorProbability`, se sortea un uniforme `u` del flujo derivado `<hostId>#error` (ADR-033 § 1.3)
  por decisión; los bordes se recorren en orden de documento y vence el primero cuya
  `errorProbability` acumulada supere `u`; si no vence ninguno, el token sigue su camino normal. Un
  sorteo, tenga el host los bordes que tenga. Cuando los valores declarados suman 1 con margen
  `1e-9` y el redondeo deja `u` por encima de la última suma acumulada, vence el último borde con
  `errorProbability > 0` (la regla de redondeo de R-XOR-7). Si ningún borde del host declara el
  campo, no se sortea nada. *(prueba: #702)*
- **R-ERR-3 — Error en una tarea.** La instancia hizo su trabajo: cuenta `completed`, se cierra con
  `status = "completed"`, entra en las estadísticas de duración, cobra su `fixedCost` y libera sus
  unidades al terminar, como siempre. El token sale por el primer flujo de salida del borde en vez
  del del host (el flujo de salida del host no cuenta), con las marcas OR del token del host
  (R-BND-6). *(prueba: #702)*
- **R-ERR-4 — Error en un subproceso.** El token que sale va al borde en vez de al destino de la
  salida; el flujo de salida sí cuenta, porque el token llegó al fin interno. Todo lo del caso que
  siga dentro del subproceso se cancela como dice R-BND-17, y el token que sale por el borde
  conserva las marcas OR del token que salía. Cuando el flujo sale también de subprocesos que lo
  envuelven, decide primero el más interno, y un token enviado a su borde de error no ha salido de
  los demás; un flujo que además entra al subproceso siguiente solo entra si el token no fue
  enviado a un borde de error. Los demás flujos de la misma división que todavía no se habían
  seguido se cancelan con el resto y no cuentan. *(prueba: #702)*
- **R-ERR-5 — Resultados.** El borde cuenta un `started` y un `completed` por disparo, en el mismo
  instante, y no emite fila en el event log; como un temporizador de borde, no está sujeto a
  `W-REPLICACIONES-SIN-OBSERVACIONES`. Sin `errorProbability` nunca dispara (probabilidad 0) y el
  motor avisa `W-ERROR-SIN-PROBABILIDAD` cada vez que un token entra a su host (la habilitación de
  una tarea, la apertura de una instancia de subproceso), agregado como cualquier otro aviso (§17).
  *(prueba: #702)*

---

## 10. Llegadas, parada, warmup y replicaciones

- **R-ARR-1 — Un generador por start.** Cada `start` con `interTriggerTimer` genera casos. La
  primera llegada ocurre en `t = 0`; la siguiente en `t + muestra` con una muestra nueva de
  `interTriggerTimer` tomada del stream de ese `start`. Un `start` con `triggerCount` y **sin**
  `interTriggerTimer` equivale al default `interTriggerTimer: {"type":"constant","value":0}`, es
  decir `triggerCount` llegadas en `t = 0`: es lo que hace el nivel 1 de Bizagi, cuya configuración
  son solo «porcentajes de activación en cada flujo saliente de gateways exclusivos/inclusivos y
  "Max. arrival count" en el Start Event», sin ningún campo de tiempo con el que espaciarlas
  (`help.bizagi.com/platform/en/level_1_example.htm`). Solo el `start` sin ninguno de los dos campos
  no genera nada y avisa `W-START-SIN-LLEGADAS`. *(prueba: LILA-026, LILA-186)*
- **R-ARR-2 — Fin de la generación.** Un generador deja de emitir cuando ocurre lo primero de:
  (a) ha emitido `triggerCount` casos; (b) el instante de la siguiente llegada es `≥ t_stop`.
  *(prueba: LILA-026)*
- **R-ARR-3 — Parada de la corrida.** `t_stop = run.duration` si está definido; si no, la corrida
  termina cuando el heap se vacía. Con ambos definidos, manda lo primero que ocurra: el heap vacío
  también termina la corrida antes de `run.duration`. Es error `E-SIN-PARADA` que no haya ni
  `run.duration` ni ningún `triggerCount` **en un start** (solo el `start` monta generador, R-ARR-1:
  un `triggerCount` en un `timer` intermedio es `E-CAMPO-NO-APLICA` y no cuenta como parada). *(prueba: LILA-026, LILA-013)*
- **R-ARR-4 — Ejemplo normativo.** `duration = 3600`, `triggerCount = 10000`, llegadas constantes
  cada 10 s ⇒ llegadas en `t = 0, 10, …, 3590` ⇒ `started = 360`. *(prueba: LILA-026)*
- **R-ARR-5 — En vuelo al parar.** En `t_stop` se descartan los eventos pendientes. Los casos
  iniciados y no terminados cuentan en `started` y **no** en `completed`; `inFlight = started −
  completed`. Sus tareas a medias no aportan a `processing` ni a `resourceWait`. Es el criterio de
  Bizagi. *(prueba: LILA-026, LILA-028)*
- **R-ARR-6 — Llegadas con calendario.** Si el `start` declara `calendar`, una llegada que cae en
  tiempo cerrado se **desplaza** al siguiente instante abierto (`nextOpen`); no se pierde y no se
  acumulan varias en el instante de apertura salvo que el propio muestreo las genere. La cadencia
  sigue midiéndose en tiempo de reloj. *(prueba: LILA-041)*
- **R-ARR-7 — Warmup.** `run.warmup` (segundos desde `run.start`) excluye de **todas** las
  estadísticas los casos **iniciados** antes de `warmup`, pero esos casos existen: ocupan recursos,
  hacen cola y afectan a los demás. Un caso iniciado en `warmup − 1` no cuenta aunque termine
  después. Tampoco aporta directamente a costos ni integrales: `queueLength` y utilización
  integran solo el estado atribuible a la cohorte medida en `[warmup, t_stop]`; la ocupación
  pre-warmup sí puede retrasar indirectamente a esa cohorte. *(prueba: LILA-027, LILA-033)*
- **R-ARR-8 — Replicaciones.** `run.replications = R` corre R veces la misma configuración; la
  replicación `r` (0-indexada) usa streams derivados de `(seed, r, elementId)`. Por KPI se reportan
  `n` (las replicaciones que lo observaron, una observación cada una), `mean` y —solo con
  `n ≥ 2`— `sd` (muestral, `n − 1`) y `ci95 = mean ± t(0,975; n−1) · sd / √n`. En un KPI
  incondicional `n = R`; uno condicional (las duraciones de una tarea, el tiempo de ciclo y de
  espera del proceso o de un desenlace, listados en `RESULTS_FORMAT.md` § 8) solo lo observan las
  replicaciones donde ocurrió, y el cero de conjunto vacío de las demás no es una observación. Con
  `R = 1` no hay `ci95`. Los casos **no** se comparten entre replicaciones: cada una parte del
  estado vacío. *(prueba: LILA-027, #356)*
- **R-ARR-9 — Agregado público multi-réplica.** En `simulate()`, cada campo numérico top-level es
  la media del mismo campo agregado por replicación, sobre las replicaciones que lo observaron
  (R-ARR-8), y 0 si ninguna lo observó; no es la primera replicación ni una muestra agrupada de
  todos los casos. En una corrida completa coincide con el `mean` del mismo path en
  `replications.kpis`: los dos salen de la misma selección de observaciones. Cuando algunas
  replicaciones observaron una tarea, un timer, el proceso o un desenlace y otras no, la corrida
  avisa `W-REPLICACIONES-SIN-OBSERVACIONES`. *(prueba: LILA-029, #356; decisión: ADR-024)*
- **R-ARR-10 — Cancelación cooperativa.** `opts.signal` se comprueba entre eventos y entre
  replicaciones. El resultado parcial lleva `cancelled: true` y `completedReplications`; el
  top-level conserva la réplica parcial, pero `replications.kpis` solo usa replicaciones completas
  y se omite si hay menos de dos. Cada evento DES se cierra atómicamente: una señal activada desde
  `onEvent` surte efecto antes del siguiente evento, no entre completar una tarea y recorrer sus
  flujos salientes instantáneos. *(prueba: LILA-029)*
- **R-ARR-11 — Una parte del proceso de la que un caso nunca puede salir (#727).** Solo cuando
  el escenario no tiene `run.duration` (con ella, R-ARR-3 detiene la corrida de todos modos y un
  caso atascado queda en curso al corte). Antes del primer evento, el lint y `core/`
  (`packages/engine/src/core/endless.ts`) miran el grafo aplanado, con todos los subprocesos
  embebidos:
  - un token puede avanzar por todo sequence flow salvo uno que sale de un gateway exclusivo
    cuyo peso según R-XOR-1…5 es exactamente 0 (una `probability: 0` explícita, o el residuo 0
    que recibe un flujo sin declarar), y uno que sale de un gateway inclusivo con `probability`
    0 que no es su respaldo de R-OR-3. Un gateway con `conditions` en alguna salida, o cuyos
    pesos suman 0 (`E-XOR-SUMA-CERO`), conserva todas sus salidas. Una tarea o un subproceso
    también puede pasar a cada uno de sus eventos adjuntos;
  - una salida es un end, un terminate, un nodo sin flujo saliente y cualquier nodo dentro de un
    subproceso embebido que tenga un evento adjunto propio o en uno que lo contenga;
  - un nodo es alcanzable desde un start que genera llegadas (R-ARR-1). Un gateway paralelo o
    inclusivo convergente con dos o más flujos entrantes espera tokens concretos del mismo caso
    (todas las entradas, R-AND-2; las ramas que activó su fork emparejado, R-OR-5), así que solo
    se atraviesa cuando cada entrada recibe uno con certeza: cuando, para algún start, todas sus
    entradas se alcanzan incondicionalmente, es decir, por flujos y bifurcaciones paralelas,
    nunca saliendo de un gateway exclusivo, inclusivo o de eventos divergente, nunca por un
    evento adjunto y nunca saliendo de un nodo que un evento adjunto interruptor (propio o de un
    subproceso que lo contenga) puede desviar. Si no, el alcance se detiene en ese join.
  Si un nodo alcanzable no tiene camino hasta una salida y está en un ciclo que un token puede
  recorrer (uno que nunca espera en un join que no se atraviesa), un caso que llega ahí da
  vueltas para siempre y la corrida no se detendría nunca: es error `E-CICLO-SIN-SALIDA`. Un caso
  que solo puede acabar esperando en un join no se informa: el heap se vacía igual. El mensaje
  nombra el primer nodo de ese tipo y, si lo hay, el gateway cuyas salidas tienen
  probabilidad 0, cada uno por su nombre con el id (el id solo si no tiene nombre); el lint cita
  `elements.<gatewayId>`, o `run.duration` si no hay gateway. Un proceso con un terminate y
  alguna bifurcación (un gateway paralelo o inclusivo con dos o más salidas, o un evento adjunto
  no interruptor) nunca se marca, porque un terminate en otra rama puede terminar el caso.

  No es una garantía general de que la corrida termine. Solo lee probabilidades exactamente 0;
  un caso que nunca termina por cualquier otra razón (un temporizador o evento que nunca dispara,
  un join que espera para siempre, un bucle cuya salida depende de datos o de `conditions` que
  nunca se cumplen) no se detecta y se comporta como en la 1.0.0. Tampoco un ciclo al que solo se
  llega por un gateway paralelo o inclusivo convergente que no se atraviesa: por ejemplo, una
  bifurcación paralela en la que una rama pasa por una elección exclusiva antes del join, seguida
  de un ciclo cuyas salidas tienen probabilidad 0. Esa corrida también se comporta como en la
  1.0.0. Los ciclos de tiempo cero en corridas con `run.duration` siguen siendo de R-TOK-7.
  *(prueba: #727)*

---

- **R-ARR-12 — Fases de llegada.** Un `start` puede declarar `arrivalPhases`, una lista de
  `{ from, interTriggerTimer }` con `from` en segundos de reloj desde `run.start`, cada una posterior
  a la anterior. Desde `from`, el tiempo entre llegadas se sortea de la `interTriggerTimer` de la
  fase, hasta que empieza la siguiente; antes de la primera fase rige la `interTriggerTimer` del
  propio elemento, que es obligatoria (`E-FASES-LLEGADA`, como también una fase que no empieza
  después de la anterior). Un sorteo que caería en el inicio de la fase siguiente o después se
  descarta, y la siguiente llegada se sortea otra vez desde ese inicio con la distribución de la
  nueva fase; con tiempos exponenciales es exacto, porque no tienen memoria. Todos los sorteos
  salen del flujo propio del start (R-DET-2), `triggerCount` cuenta juntas las llegadas de todas
  las fases, y un calendario sigue desplazando cada llegada después (R-ARR-6). Un start sin fases
  sortea exactamente igual que antes, así que ningún otro número cambia. Es la forma de modelar
  un periodo de más demanda sin un segundo start: una tasa un 28 % mayor durante ocho semanas es
  una fase que abre la ventana y otra que la cierra. *(prueba: `arrival-phases.test.ts`)*

## 11. Recursos

`scenario.resources[pool] = { name, type: "role"|"equipment", capacity, costPerHour, fixedCost,
calendar }`. En la tarea: `resources: [{ ref, quantity }]` y `selection: "and" | "or"`.

- **R-REC-1 — Pool con capacidad entera.** `capacity` es obligatorio y es un entero `≥ 1`, **o** la
  lista de tramos `[{ calendar, capacity }]` de R-CAL-11, en la que cada `capacity_i` es a su vez un
  entero `≥ 1` y la capacidad del pool varía con el reloj. Un pool es un contador de unidades
  idénticas: no hay identidad individual de recurso en v1 (el event log registra el **pool**, no la
  unidad), y eso no cambia con la capacidad variable —lo que varía es cuántas unidades hay, no
  cuáles—. Fuera de R-CAL-11 el resto de esta sección lee `capacity` por un único camino y no
  distingue las dos formas. *(prueba: LILA-033, LILA-164)*
- **R-REC-2 — Defaults de la asignación.** `quantity` ausente vale 1. `selection` ausente vale
  `"and"`. Con un solo pool, `and` y `or` son equivalentes. `quantity > capacity` del pool es error
  `E-REC-CANTIDAD` citando tarea y pool (esperaría para siempre); con capacidad por intervalos el
  tope es el **máximo de la semana**, no la suma de los tramos (R-CAL-11). Una `ref` a un pool inexistente es
  error `E-REC-DESCONOCIDO`, un pool repetido en la misma tarea es `E-REC-DUPLICADO` y una
  `capacity` que no sea entero ≥ 1 es `E-REC-CAPACIDAD`. Los cuatro se comprueban en un preflight
  **antes de cualquier callback público**: una corrida no puede emitir filas ni progreso y fallar
  después. Desde LILA-034 múltiples pools con selección ausente o `"and"` son válidos y desde
  LILA-035 también lo es `"or"`. `quantity > capacity` es error también en una alternativa OR: la
  alternativa nunca podría arrancar y el escenario está mal declarado aunque otra sí quepa.
  *(prueba: LILA-013, LILA-033, LILA-034, LILA-035, LILA-042)*
- **R-REC-3 — Cola FIFO por instante de habilitación.** Cada pool tiene una cola ordenada por
  `(enabled, seq)` ascendente, donde `seq` es el contador monótono del evento que habilitó al token.
  Como `seq` es único, el orden es total y determinista: **no hay empates reales**.
  *(prueba: LILA-033, LILA-023)*
- **R-REC-4 — Selección AND: atómica, sin retención parcial.** La tarea entra en la cola de todos
  sus pools. Arranca cuando **todos** ellos tienen simultáneamente `quantity` unidades libres; en
  ese instante se descuentan todas de golpe. Nunca se retiene un recurso mientras se espera otro,
  así que **no puede haber deadlock**. Las filas y `assignments` conservan el orden declarado en
  el escenario aunque el índice interno use todos los pools. *(prueba: LILA-034)*
- **R-REC-5 — FIFO con salto en la asignación AND.** En cada liberación se recorre la cola en orden
  FIFO global `(enabled, seq)` y arranca el **primer candidato satisfacible**; un candidato que no
  puede arrancar no bloquea a los que van detrás. Es una desviación deliberada del FIFO estricto:
  sin ella, un candidato multi-pool bloqueado congelaría el pool entero. El salto es **entre
  firmas de requisitos distintas**: todas las solicitudes que piden un único pool comparten una sola
  cola FIFO por pool, así que una cabeza single-pool que no cabe sí bloquea a las que van detrás en
  ese mismo pool, aunque pidan menos unidades (ADR-026). *(prueba: LILA-034, LILA-033)*
- **R-REC-6 — Selección OR.** La tarea se encola en **todos** los pools alternativos y arranca con
  el primero que tenga `quantity` unidades libres; al arrancar se retira de las demás colas y solo
  ocupa unidades del pool elegido. Cada alternativa entra en la cola FIFO de su pool con el **mismo**
  `(enabled, seq)`, así que OR, AND y single-pool compiten en igualdad en cada pool (R-REC-5).
  **Desempate**: cuando en el mismo instante hay varias alternativas libres, gana la que aparece
  **primero en el array `resources`** de la tarea (orden de documento del escenario). Es la única
  regla: da igual por qué liberación llegó la disponibilidad, porque todas las liberaciones de un
  mismo instante se aplican antes de planificar. El pool efectivamente usado se registra en
  `resourceId` del event log y una OR produce **exactamente una** fila de asignación (R-REC-11);
  sus costos son los del pool usado. *(prueba: LILA-035)*
- **R-REC-7 — Ocupación y liberación.** Las unidades se ocupan en `started` y se liberan en `ended`
  (o al morir el caso, R-EVT-5). No hay apropiación (`preempt` es campo reservado, §15) ni
  prioridades: una tarea empezada nunca se interrumpe salvo por `terminate`. *(prueba: LILA-033)*
- **R-REC-8 — Espera por recurso.** `resourceWait = started − enabled − offHoursWait[enabled,
  started]`. Sin calendarios, `offHoursWait = 0` y queda la definición de la sección 6 del documento
  de estructura: `resourceWait = started − enabled`. *(prueba: LILA-036, LILA-041)*
- **R-REC-9 — Un mismo pool no se pide dos veces.** Dos entradas con la misma `ref` en una tarea es
  error `E-REC-DUPLICADO`: la cantidad se expresa con `quantity`. *(prueba: LILA-013)*
- **R-REC-10 — Elementos sin recursos.** `start`, `end`, `terminate`, `throw`, `errorBoundary`,
  gateways y `timer` nunca consumen recursos. Solo `task` (y por tanto `callActivity`) admite `resources`.
  *(prueba: LILA-021, LILA-026)*
- **R-REC-11 — Filas por asignación.** Cada asignación efectiva de pool produce una fila plana con
  `resourceId` y `resourceQuantity`; una actividad sin pool produce exactamente una fila sentinel
  con `resourceId`, `resourceQuantity` y `allocationIndex` en `null`. Una actividad AND/OR que se cierra mientras aún espera
  también emite una sola sentinel, porque todavía no existe asignación; una vez iniciada emite sus
  asignaciones efectivas. Las filas se agrupan por `activityInstanceId`, nunca mediante un array
  anidado. Métricas de actividad y caso deduplican por `(replication, activityInstanceId)`; costos y
  ocupación de recurso sí se suman por fila. *(decisión: ADR-025; prueba: LILA-033, LILA-034,
  LILA-037)*

---

## 12. Calendarios (ADR-016)

Bizagi no documenta su semántica de calendarios; esta es la de Lila, ajustable si alguien aporta el
comportamiento real de L-Sim/Bizagi.

`scenario.calendars[nombre] = { intervals: [{ days: ["MON"…"SUN"], from: "HH:MM", to: "HH:MM" }], holidays?: [...] }`.
Desde #82 un intervalo también puede repetirse por mes o por año (`monthDays`, `monthWeekdays`,
`dates`, R-CAL-12/13), y `holidays` cierra días enteros (R-CAL-14).

- **R-CAL-1 — Patrón semanal relativo a `run.start`.** Los días y horas se interpretan en el mismo
  offset UTC que `run.start`. No hay DST ni zonas horarias por recurso en v1 (`timezone` es un
  campo reservado, §15, y R-CAL-15 fija el límite). El patrón se repite indefinidamente. La
  recurrencia mensual y anual y los festivos (R-CAL-12 … R-CAL-14) se leen en ese mismo offset.
  *(prueba: LILA-040)*
- **R-CAL-2 — Intervalos.** `from` inclusivo, `to` exclusivo. **`to > from` es obligatorio** (R13 de
  `SCENARIO_FORMAT.md`): ningún intervalo cruza la medianoche, y una ventana nocturna se declara
  como dos intervalos (p. ej. `22:00–24:00` del lunes y `00:00–06:00` del martes). `to` admite
  `"24:00"`, la medianoche del día siguiente, y es el único sitio donde se admite: sin ella el
  formato no sabría decir "hasta el final del día" —el tope de `HH:MM` es `23:59` y `to` es
  exclusivo— y tanto un 24×7 escrito a mano como esa ventana nocturna perderían 60 s cada noche en
  silencio. Los intervalos de un mismo calendario se normalizan uniendo solapes **y adyacencias**,
  así que los dos de la ventana nocturna quedan como uno solo. Un calendario con `intervals: []` es
  error `E-CAL-VACIO` (nunca abriría). *(prueba: LILA-040, LILA-041, LILA-042)*
- **R-CAL-3 — Primitivas.** `isOpen(t)`, `nextOpen(t)` (el propio `t` si ya está abierto) y
  `addWorkingTime(t, d)` (instante en que se han consumido `d` segundos abiertos desde `t`; con
  `d ≤ 0` devuelve `t` tal cual, aunque esté cerrado, y si `d` termina justo al cerrar un intervalo
  devuelve ese cierre). Derivadas: `openTime(a, b)` (segundos abiertos contenidos en `[a, b)`, base
  de `offHoursWait` y de `availableTime`) e `intersect(cal1, cal2)` (calendario de intervalos
  comunes, R-CAL-4). Son las únicas operaciones de calendario del motor: **no hay eventos de
  apertura/cierre en el heap**, la disponibilidad se resuelve al planificar. *(prueba: LILA-040)*
- **R-CAL-4 — Una tarea solo arranca en horario abierto.** `started = nextOpen(instante en que hay
  recursos)`. El calendario aplicable a una tarea es la **intersección** de los calendarios de los
  pools que ocupa (selección AND) o el del pool asignado (selección OR); si además el elemento
  declara `elements[id].calendar`, se intersecta también. Sin recursos, el del elemento; sin
  ninguno, 24×7. Si la intersección queda **vacía** la tarea nunca podría arrancar: es error
  `E-CAL-VACIO` citando la tarea; en selección OR se comprueba **cada alternativa por separado**,
  porque cualquiera de ellas basta para arrancar. La intersección asume que los dos calendarios
  comparten `offset`, que en v1 es global porque sale de `run.start`; si algún día `timezone` por
  recurso deja de ser un campo reservado (§15), habrá que reconciliar los offsets antes de
  intersecar. *(prueba: LILA-041)*
- **R-CAL-5 — El processingTime se pausa y se reanuda.** La duración muestreada se consume **solo**
  en tiempo abierto: `ended = addWorkingTime(started, d)`. Al cerrar el turno la tarea se congela y
  reanuda en la siguiente apertura. Ejemplo normativo: tarea de 2 h que arranca a las 17:30 con
  calendario 9:00–18:00 ⇒ termina a las 10:30 del siguiente día hábil. *(prueba: LILA-040,
  LILA-041)*
- **R-CAL-6 — La unidad de recurso queda reservada desde la concesión y durante el cierre.** La
  unidad se descuenta del pool en el instante en que el planificador la **concede**, no en
  `started`: si la concesión cae en tiempo cerrado, la unidad queda reservada mientras la tarea
  espera a la apertura y **no** se reasigna a otro token. Tampoco se reasigna mientras la tarea
  está pausada fuera de horario. En ninguno de los dos tramos acumula `busyTime` ni costo por
  hora. *(prueba: LILA-041, LILA-036)*
- **R-CAL-7 — `offHoursWait` separado de `resourceWait`.** `offHoursWait` de una fila del log es el
  tiempo **cerrado** contenido en `[enabled, ended]`, sumando el cerrado antes de arrancar y el
  cerrado durante el procesamiento. Ejemplo normativo (el de R-CAL-5): `offHoursWait = 15 h`
  (18:00→09:00) y `resourceWait = 0`. *(prueba: LILA-041)*
- **R-CAL-8 — Identidad de tiempos.** Para toda fila del log:
  `ended − enabled = resourceWait + offHoursWait + processing`, donde `processing` es la duración
  muestreada (tiempo abierto efectivamente trabajado). *(prueba: LILA-036, LILA-041)*
- **R-CAL-9 — Utilización sobre horas disponibles.** Para un pool,
  `utilization = busyTime / Σᵢ (capacityᵢ × openTimeᵢ)`, donde el sumatorio recorre los tramos de
  capacidad del pool (R-CAL-11) y `openTimeᵢ` es el tiempo **abierto** del calendario del tramo `i`
  dentro de la ventana de medida `[warmup, t_stop]`. Con la forma numérica hay un solo tramo y la
  fórmula colapsa en `busyTime / (capacity × availableTime)`, con `availableTime` el tiempo abierto
  del calendario del pool dentro de esa misma ventana (o el tiempo total de la ventana si no tiene
  calendario). La ventana es siempre `[warmup, t_stop]`, **no** la duración declarada del escenario:
  con una corrida que para al agotarse las llegadas (R-ARR-3) las dos difieren y las utilizaciones
  no son las mismas. Bizagi usa la duración declarada en su nivel 4 —y `[warmup, t_stop]` en el
  nivel 3—; la conversión es exacta y está en `docs/BIZAGI_PARITY.md` § D7:
  `util_bizagi = util_lila × ventana_lila / duración_declarada`. Lila **no** cambia de denominador
  por eso. Es la única definición que hace comparables los niveles 3 y 4 de Bizagi.

  La métrica es **atribuible a la cohorte medida**, no un sensor del estado físico del pool:
  `busyTime` excluye por R-ARR-7 los casos nacidos antes del `warmup`, mientras el denominador
  conserva toda la capacidad disponible de `[warmup, t_stop]`. Por ello puede valer 0 aunque un
  caso de calentamiento mantenga ocupado el pool durante toda la ventana; descontar esa ocupación
  del denominador mezclaría cohortes y haría que ya no representase capacidad disponible.

  Tampoco está acotada artificialmente a 1. Con capacidad por turnos, una tarea iniciada antes de
  una bajada sigue ejecutándose por R-CAL-11: el `busyTime` observado puede superar
  `Σᵢ capacityᵢ × openTimeᵢ` y la utilización será `> 1`. Ese exceso es evidencia de trabajo no
  interrumpido sobre la plantilla posterior; el resultado conserva el valor y emite
  `W-UTILIZACION-MAYOR-UNO` por pool. Solo se tolera el ruido de coma flotante de unas pocas ULP
  alrededor de 1 al decidir si emitir el aviso.
  *(prueba: LILA-041, LILA-036, LILA-164, LILA-204)*
- **R-CAL-10 — Matriz recurso × calendario con calendario por defecto.** Cada pool puede declarar
  `calendar`; si no lo hace, usa el calendario llamado `default` si existe, y si no existe, 24×7.
  Una `calendar` que no existe en `calendars` es error citando el pool: `E-REF-DESCONOCIDA` si lo
  caza el lint estático de `validateScenario` (el camino normal, R9 de `SCENARIO_FORMAT.md`) y
  `E-CAL-DESCONOCIDO` si lo caza el guardia de `core/sim.ts`, que no puede importar el validador
  y se defiende solo. Unificar los dos códigos en uno toca `core/`.
  *(prueba: LILA-041, LILA-042)*
- **R-CAL-11 — Capacidad por turno dentro de un mismo pool.** `resources[pool].capacity` admite,
  además del entero, la lista de tramos `[{ calendar, capacity }]` (§ 2.4 y R16 de
  `SCENARIO_FORMAT.md`): 3 enfermeras de día y 1 de noche son **un** pool, no tres. Es el
  «Resources → Calendars → quantity» de Bizagi, el que hace falta para el nivel 4. El contrato
  completo:
  - **Apertura por unión.** El pool está **abierto** cuando lo está **cualquiera** de los
    calendarios de sus tramos. Si los turnos cubren las 24 h el pool es un 24×7 y ninguna tarea que
    lo use tiene `offHoursWait`. Ese calendario-unión es el que entra en la intersección de
    R-CAL-4.
  - **Capacidad en `t` por suma.** La capacidad en el instante `t` es la **suma** de los
    `capacity_i` cuyos `calendar_i` están abiertos en `t`. Dos calendarios que se **solapan suman**
    —a diferencia de los intervalos de un mismo calendario, que se unen (R-CAL-2)—, porque cada
    tramo declara un grupo distinto de unidades del mismo rol: `[{dia, 2}, {24x7, 1}]` son 3
    unidades de día y 1 de noche.
  - **Durante el cierre del pool entero vale la capacidad del primer instante abierto posterior.**
    En un `t` cerrado para todos los tramos la capacidad no es 0 sino la del siguiente
    `nextOpen(t)`. Es lo que conserva R-CAL-6 —la unidad concedida en tiempo cerrado sigue
    reservada, no desaparece bajo los pies del token que espera la apertura— y lo que deja el caso
    de un solo tramo bit a bit igual al de M3, es decir R-DEG-2 intacta.
  - **Cerrar un tramo no interrumpe nada.** Al bajar la capacidad, las tareas en curso **siguen**:
    no hay apropiación (R-REC-7), así que `used` puede quedar temporalmente **por encima** de la
    capacidad del instante hasta que terminen. Lo que la bajada sí impide es **conceder** nuevas
    unidades: hasta que `used` vuelva a caer por debajo de la capacidad del instante no arranca
    nadie más.
  - **Un solo evento de calendario en el heap.** La **subida** de capacidad de un pool variable es
    el único evento de calendario que existe (despierta la cola); una bajada no planifica nada,
    porque no habilita a nadie. El resto de la disponibilidad se sigue resolviendo al planificar
    (R-CAL-3).
  - **Validación.** `capacity` por intervalos y `calendar` del pool son **excluyentes**
    (`E-CAPACIDAD-Y-CALENDARIO`, R16): el calendario ya va en cada tramo. Cada `calendar_i` debe
    existir (R9, `E-REF-DESCONOCIDA` en el lint y `E-CAL-DESCONOCIDO` en el guardia de `core/`,
    igual que R-CAL-10). Cada `capacity_i` es entero `≥ 1` y la lista no puede estar vacía
    (`E-REC-CAPACIDAD`). `quantity` de una tarea se valida contra el **máximo de la semana**, no
    contra la suma declarada: 3 + 1 unidades en turnos disjuntos nunca son 4 simultáneas.
  - **Equivalencia con la forma numérica.** `{ capacity: 3, calendar: "dia" }` y
    `{ capacity: [{ calendar: "dia", capacity: 3 }] }` producen exactamente el mismo resultado; el
    entero es el caso de un solo tramo y no sube `version` (§ 9 de `SCENARIO_FORMAT.md`).
  - **Utilización y costo.** Se reportan **por rol**, no por turno, y el denominador es el de
    R-CAL-9: `busyTime / Σᵢ (capacityᵢ × openTimeᵢ)` sobre `[warmup, t_stop]`.
  *(prueba: LILA-164)*
- **R-CAL-12 — Recurrencia mensual (#82).** Además de `days`, un intervalo puede repetirse por mes:
  `monthDays: [n…]` abre el día `n` de cada mes (`1…31`), o contando desde el final (`-1` es el
  último día, `-2` el anterior). Un día que no existe en un mes —el 31 de un mes de 30 días, el 30
  de febrero— se **salta**, nunca se mueve a otro día: la misma regla que `BYMONTHDAY` de
  iCalendar. `monthWeekdays: [{ nth, day }]` abre el `nth` día de la semana del mes (`1…5`), o
  contando desde el final (`-1` es el último): `{ nth: -1, day: "FRI" }` es el último viernes. Un
  mes sin quinto lunes se salta `{ nth: 5, day: "MON" }`. *(prueba: #82)*
- **R-CAL-13 — Recurrencia anual (#82).** `dates: ["MM-DD"…]` abre esa fecha cada año. `"02-29"` es
  válida y solo abre en años bisiestos (regla gregoriana: 2100 no lo es); una fecha que no existe
  nunca, como `"02-30"`, es error de esquema. Cada intervalo lleva **exactamente un** selector de
  días —`days`, `monthDays`, `monthWeekdays` o `dates`—; mezclarlos en un calendario se hace con
  varios intervalos, que se unen como cualquier otro (R-CAL-2). *(prueba: #82)*
- **R-CAL-14 — Festivos (#82).** `holidays: ["YYYY-MM-DD" | "MM-DD"…]` cierra esos días civiles
  **enteros** (00:00–24:00 en el offset de `run.start`), digan lo que digan los intervalos:
  `"YYYY-MM-DD"` una vez, `"MM-DD"` cada año. Un festivo en un día que ya estaba cerrado no cambia
  nada. Una tarea que llegaría a un festivo se pausa y se reanuda en la apertura siguiente
  (R-CAL-5), y el tiempo cerrado cuenta como `offHoursWait` (R-CAL-7) y no como tiempo disponible
  (R-CAL-9). El festivo de un tramo de capacidad baja solo ese tramo (R-CAL-11). Un calendario
  cuyas aperturas caen todas en sus propios festivos nunca abre: `E-CAL-VACIO`, que el lint
  reporta en `calendars.<nombre>` y `core/` al compilar.
  Un calendario solo con `days` y sin festivos es exactamente el calendario semanal de R-CAL-1:
  mismo camino de código, mismos bytes (R-DEG-2). También lo es uno cuyos únicos festivos son
  fechas puntuales anteriores a `run.start` o en días de la semana en que su patrón nunca abre: se
  descartan al compilar. Cualquier otro festivo toma el camino fechado, cuyos resultados pueden
  diferir de los semanales en el último ULP (unos 10⁻¹⁵ relativos) aunque el festivo caiga después
  del final de la corrida, porque el motor no conoce ese final al compilar un calendario. El texto
  del error de un calendario que solo abre en sus festivos es `calendars.<nombre>: todas las
  aperturas del calendario caen en uno de sus festivos.` Todo lo fechado es aritmética de días civiles,
  sin `Date` ni `Intl` (R-DET-5): el resultado no depende de la zona horaria del proceso que lo
  corre. *(prueba: #82)*
- **R-CAL-15 — Sin zona horaria propia ni DST (límite).** Toda fecha y hora de un calendario se lee
  en el offset UTC fijo de `run.start`, durante toda la corrida. Una corrida que cruza un cambio
  de horario conserva ese offset: el reloj civil del lugar se mueve una hora y el calendario no lo
  sigue. La zona horaria propia con DST (`timezone` en `calendars` y `run`) sigue siendo un campo
  reservado (§15): hacerlo bien exige la base de datos de zonas IANA dentro de `core/`, que hoy no
  tiene ninguna. Alternativa: partir el escenario en el cambio, o correr a mano los intervalos
  afectados. *(prueba: #82)*

---

## 13. Costos

- **R-COST-1 — Costo por elemento.** `element.fixedCostTotal = elements[id].fixedCost × completados`
  (solo los completados dentro de la ventana de estadísticas). Se carga en `ended`.
  *(prueba: LILA-036)*
- **R-COST-2 — Costo por recurso.**
  `resource.fixedCost = pool.fixedCost × usos`, donde *usos* es la suma de `quantity` sobre las
  filas del log que ocupan el pool (una tarea que ocupa 2 unidades son 2 usos);
  `resource.unitCost = pool.costPerHour × busyTime / 3600`;
  `resource.totalCost = fixedCost + unitCost`. `busyTime` es tiempo **abierto** ocupado, sumado
  sobre las unidades ocupadas (una tarea que ocupa `quantity = 2` durante 1 h aporta 2 h).
  *(prueba: LILA-036)*
- **R-COST-3 — Costo de una fila del log.**
  `row.cost = row.elementCost + row.resourceCost`. `elementCost` vale el fijo del elemento solo en
  la primera fila de la instancia (orden del array `resources`) y 0 en las demás; para el sentinel
  es el fijo del elemento. `resourceCost = pool.fixedCost × quantity + pool.costPerHour × quantity
  × busyTime_fila / 3600` si el pool llegó a ocuparse, y 0 mientras siguió en cola. Así el fijo del
  elemento no se duplica en AND y cada componente es reconstruible. *(decisión: ADR-025; prueba:
  LILA-037, LILA-036)*
- **R-COST-4 — Costo por caso y total.** `costo(caso) = Σ row.cost de sus filas`;
  `process.costPerCase` = media sobre los casos **completados** de la ventana;
  `process.totalCost = Σ row.cost` de todas las filas de la ventana, incluidas las parciales de
  casos en vuelo. `element.fixedCostTotal = Σ row.elementCost`, no `Σ row.cost`. De ahí sale la identidad verificable
  `totalCost = Σ fijo × usos + Σ porHora × horas ocupadas`. *(prueba: LILA-036)*
- **R-COST-5 — Costos ausentes.** `fixedCost` y `costPerHour` ausentes valen 0. Costos negativos los
  rechaza el esquema. *(prueba: LILA-013)*
- **R-COST-6 — Nada de costo por espera.** En v1 esperar no cuesta: un recurso ocioso o una cola no
  generan costo. *(prueba: LILA-036)*

---

## 14. Degradación

El motor no tiene “niveles”: el escenario que no dice algo obtiene el comportamiento neutro. Es lo
que hace que el mismo modelo sirva de nivel 1 a nivel 4 de Bizagi.

- **R-DEG-1 — Sin `resources` en el escenario ⇒ capacidad infinita.** Ninguna tarea espera; toda
  `resourceWait` es 0; no hay tablas de recurso ni costos por hora. El resultado debe ser
  **idéntico bit a bit** al del mismo escenario corrido por el motor de M1. *(prueba: LILA-039)*
- **R-DEG-2 — Sin `calendars` ⇒ 24×7.** `isOpen` siempre verdadero, `offHoursWait = 0`,
  `availableTime` = duración de la ventana. El resultado debe ser **idéntico bit a bit** al del
  mismo escenario corrido por el motor de M2. *(prueba: LILA-043)*
- **R-DEG-3 — Sin `processingTime` en una tarea ⇒ duración 0** más aviso `W-TAREA-SIN-TIEMPO`
  citando el id. La tarea sigue ocupando recursos durante 0 segundos. Si el escenario no declara
  **ningún** `processingTime` —validación de rutas, como el nivel 1 de Bizagi— el aviso es **uno
  solo** que lista los ids: un aviso por tarea ahí es ruido por diseño, no un olvido concreto.
  *(prueba: LILA-042, LILA-198)*
- **R-DEG-4 — Sin `probability` ⇒ §6 y §7.** Sin `warmup` ⇒ 0. Sin `replications` ⇒ 1. Sin `seed` ⇒
  `seed = 1` y aviso `W-SIN-SEED`: la corrida sigue siendo determinista y reproducible, pero el
  escenario no dice con qué semilla. Por eso `run.seed` **no** lleva default en el esquema: con
  default no se podría distinguir "no declarada" de "declarada en 1"; el 1 lo aplica el motor.
  *(prueba: LILA-013, LILA-030, LILA-198)*
- **R-DEG-5 — La degradación nunca inventa.** Ningún default introduce esperas, costos ni
  variabilidad: todos son el elemento neutro de su operación. *(prueba: LILA-039, LILA-043)*

---

## 15. Campos reservados

El esquema del escenario los **acepta** (para que un archivo escrito hoy siga validando mañana) pero
el motor los **rechaza** con error claro mientras no estén implementados (ADR-015, LILA-013).

- **R-RES-1 — Lista v1:** `priority`, `preempt`, `batch` (sección 6 del documento de estructura)
  más `timezone` en `calendars` y `run` (ADR-016, LILA-013). `holidays` estuvo en esta lista hasta
  que #82 lo implementó (R-CAL-14). `conditions` es reservado solo en
  elementos que **no** son un flujo que sale de un XOR divergente: ahí está implementado (§6.1,
  ADR-028) y en el resto sigue dando `E-RESERVADO`. *(prueba: LILA-013, E22)*
- **R-RES-2 — Texto exacto del error.**

  ```
  campo reservado, no soportado por el simulador en v1 ({ruta}).
  ```

  `{ruta}` es la ruta JSON del campo desde la raíz del escenario **resuelto**, con el id del
  elemento o del pool. Ejemplos literales:

  ```
  campo reservado, no soportado por el simulador en v1 (elements.Task_TomarPedido.priority).
  campo reservado, no soportado por el simulador en v1 (resources.cajero.preempt).
  campo reservado, no soportado por el simulador en v1 (calendars.oficina.timezone).
  ```

  Código `E-RESERVADO`. *(prueba: LILA-013)*
- **R-RES-3 — Se rechaza en `resolveScenario`, no en `simulate`.** El error aparece antes de correr
  y aborta; nunca se ignora en silencio. Un campo reservado presente pero con valor `null` (borrado
  por `extends`) **no** dispara el error. *(prueba: LILA-013, LILA-014)*
- **R-RES-4 — Campos desconocidos.** Una clave no reconocida por el esquema y que no está en la
  lista de reservados es error de esquema `E-CLAVE-DESCONOCIDA` (el esquema es cerrado): protege
  contra erratas silenciosas del tipo `capacty: 3`. Única excepción: `__proto__`, `constructor` y
  `prototype`, que la fusión de `extends` descarta antes del esquema y por tanto en silencio
  (`SCENARIO_FORMAT.md` § 6). *(prueba: LILA-013, LILA-198; excepción: LILA-204)*

---

## 16. Determinismo (ADR-017)

- **R-DET-1 — Dos fuentes de orden, ambas explícitas.** El orden de eventos es `(t, seq)` (R-TOK-3)
  y el orden de colas es `(enabled, seq)` (R-REC-3). No hay ninguna estructura iterada por orden de
  inserción de un `Map` ni por orden alfabético de ids en el camino de una decisión.
  *(prueba: LILA-030, LILA-023)*
- **R-DET-2 — Un stream por elemento.** El PRNG (mulberry32/xoshiro) se siembra con
  `hash(seed, replication, elementId)`. Cada elemento consume **solo** su stream: `interTriggerTimer`
  del `start`, `processingTime` de la tarea o el timer, los sorteos de ramaje del gateway.
  *(prueba: LILA-024)*
- **R-DET-3 — Common random numbers.** Consecuencia de R-DET-2: añadir un cajero (o cambiar una
  capacidad, un costo o un calendario) **no cambia** la secuencia de números de los elementos no
  tocados, así que un what-if se lee limpio. Es un requisito, no un efecto colateral.
  *(prueba: LILA-024, LILA-038)*
- **R-DET-4 — Consumo estable de uniformes.** Las distribuciones cerradas consumen un número fijo de
  uniformes por muestra; `normal` y `truncatedNormal` usan Box-Muller **sin cachear** el segundo
  valor (2 uniformes por muestra siempre). Las de rechazo (`gamma`, `beta`, `poisson`, `binomial`)
  consumen un número variable: eso solo desalinea el stream **de ese elemento**, nunca el de otro.
  *(prueba: LILA-025, LILA-024)*
- **R-DET-5 — Nunca `Math.random` ni `Date`.** Ni en `core/`, ni en la CLI, ni en el Worker. El
  `RunResult` no contiene marcas de tiempo de reloj real. *(prueba: LILA-032, LILA-030)*
- **R-DET-6 — Garantía de bytes.** Con la misma semilla y la misma entrada, `lila run --json`
  produce **bytes idénticos** dentro de una misma plataforma y arquitectura, en Node 22 y 24. La
  igualdad de bytes **no cruza arquitecturas**: `Math.log`, `Math.exp`, `Math.cos` y `Math.pow` no
  están correctamente redondeadas y difieren en el último bit entre, por ejemplo, `linux/x64` y
  `darwin/arm64` (solo `Math.sqrt` lo está, por el ISA). En nivel 1 y 2 esa deriva se cancela
  —`processing` es una diferencia de dos instantes desplazados por igual— y los goldens de M1
  coinciden byte a byte en las dos; en nivel 3 no, porque `resourceWait` resta el instante de un
  caso al de otro: un ULP en el reloj de llegadas sobrevive hasta `resourceWait.total`. Por eso el
  golden de nivel 3 (`test/golden/pedido-nivel3.seed-42.json`) lleva los bytes de la plataforma del
  CI, `linux/x64`, se compara byte a byte cuando `process.env.CI` está definido, y con tolerancia
  relativa `1e-9` fuera de él. Entre navegadores la igualdad también es solo estadística.
  *(prueba: LILA-030, LILA-043)*
- **R-DET-7 — Distribuciones.** Las 14 con parámetros nombrados y en segundos: `constant{value}`,
  `uniform{min,max}`, `triangular{min,mode,max}`, `exponential{mean}`, `normal{mean,sd}` (truncada a
  `≥ 0`; aviso `W-NORMAL-NEGATIVA` si `P(x<0) > 1 %`), `truncatedNormal{mean,sd,min,max}`,
  `lognormal{mean,sd}` (media y desviación **de la variable**, no de su logaritmo),
  `gamma{shape,scale}`, `erlang{k,mean}`, `weibull{shape,scale}`, `beta{alpha,beta,min,max}`,
  `poisson{mean}`, `binomial{n,p}`, `user{points:[{value,probability}]}` (empírica discreta,
  probabilidades normalizadas con aviso si no suman 1). Toda muestra de duración se trunca a `≥ 0`.
  *(prueba: LILA-025)*

---

## 17. Catálogo de errores y avisos

Desde LILA-211 los textos de todos estos códigos viven en un catálogo por idioma
(`packages/engine/src/messages/`, con el subconjunto que necesita `core/` en
`packages/engine/src/core/messages/`). El **inglés** es el idioma por defecto y el **español** una
traducción; los dos son normativos, cada uno para su idioma, y esta sección da los dos textos donde
los fija literalmente. El código (`E-…`, `W-…`) y el id de regla (`R-…`) **no** se traducen nunca.
Un test (`packages/engine/test/messages.test.ts`) mantiene en paso esta sección, el catálogo y el
código: los 67 códigos del catálogo son exactamente los que emite `packages/engine/src`, `en` y
`es` declaran las mismas entradas, y ningún literal `"CÓDIGO: …"` vive fuera del catálogo.

Errores (abortan; los de validación se devuelven en `errors[]`, los de ejecución se lanzan; la CLI sale con 1):

| Código | Cuándo |
|---|---|
| `E-NOSOP` | elemento fuera del perfil (§3, texto exacto en R-NOSOP-1/2) |
| `E-PARSE-INCOMPLETO` | el lector XML descartó parte del modelo (§3, R-NOSOP-6) |
| `E-FLUJO-COLGANTE` | sequence flow sin origen o sin destino |
| `E-ID-DUPLICADO` | dos elementos con el mismo `id` |
| `E-GATEWAY-SIN-ARISTAS` | gateway sin entradas o sin salidas |
| `E-INALCANZABLE` | nodo no alcanzable desde ningún `start` |
| `E-LIMITE-SIN-AVANCE` | presupuesto de trabajo agotado para un caso en un instante durante la ejecución (R-TOK-7); aborta `runReplication` y `simulate` |
| `E-SIN-START` / `E-SIN-END` | proceso sin start, o sin `end` ni `terminate` |
| `E-ELEMENTO-DESCONOCIDO` | clave de `elements` que no existe en el IR |
| `E-CLAVE-DESCONOCIDA` | clave no reconocida por el esquema |
| `E-PROB-RANGO` | `probability` (o `errorProbability`, §9.3) fuera de `[0,1]` |
| `E-PROB-ERROR-SUMA` | las `errorProbability` declaradas en los bordes de error de un mismo host suman más de 1 (§9.3); el lint cita `elements.<hostId>` y el guardia de `core/`, el id del host |
| `E-PROB-EN-NODO` | `probability` declarada en un nodo |
| `E-XOR-SUMA-CERO` | XOR cuyas probabilidades suman 0 |
| `E-SUBPROC-PARAMETRO` | `processingTime`/`resources`/`fixedCost` en un subproceso embebido |
| `E-TIMER-RECURSO` | `resources` en un `timer` |
| `E-REC-DESCONOCIDO` | `ref` a un pool inexistente |
| `E-REC-DUPLICADO` | el mismo pool dos veces en una tarea |
| `E-REC-CANTIDAD` | `quantity` mayor que la `capacity` del pool (con capacidad por intervalos, mayor que el máximo de la semana, R-CAL-11) |
| `E-REC-CAPACIDAD` | `capacity` que no es entero ≥ 1, o lista de tramos vacía (R-REC-1, R-CAL-11) |
| `E-CAPACIDAD-Y-CALENDARIO` | `capacity` por intervalos y `calendar` del pool declarados a la vez (R-CAL-11, R16 de `SCENARIO_FORMAT.md`) |
| `E-REF-DESCONOCIDA` | `calendar` que no existe en `calendars` (lint de `validateScenario`), incluido el de cada tramo de `capacity` |
| `E-CAL-DESCONOCIDO` | lo mismo, cazado por el guardia de `core/sim.ts` (ver R-CAL-10 y R-CAL-11) |
| `E-CAMPO-NO-APLICA` | campo declarado en un elemento que no lo admite (R4, R5, R14; `errorProbability` fuera de un borde de error, §9.3; `instances` fuera de una tarea multi-instancia, R-MI-1) |
| `E-CAL-VACIO` | calendario sin intervalos, calendario cuyas aperturas caen todas en sus propios festivos (R-CAL-14, cita `calendars.<nombre>`), o intersección de calendarios vacía (cita la tarea) |
| `E-SIN-PARADA` | ni `run.duration` ni ningún `triggerCount` |
| `E-FASES-LLEGADA` | `arrivalPhases` en un start sin su propia `interTriggerTimer`, o una fase cuyo `from` no es posterior al de la anterior (R-ARR-12) |
| `E-LLAMADA` | una call activity marcada con `lila:expand="true"` cuyo `calledElement` no es otro proceso del proyecto, que llama a un proceso que ya corre más arriba en su cadena de llamadas, o que lleva un marcador de bucle o multi-instancia (R-PLAN-6) |
| `E-CICLO-SIN-SALIDA` | sin `run.duration`, un nodo al que un caso puede llegar pero del que nunca puede salir, porque todas las salidas tienen probabilidad 0 (R-ARR-11); el lint cita `elements.<gatewayId>` (o `run.duration`) y `core/` repite la comprobación antes del primer evento |
| `E-BUCLE-SIN-SALIDA` | `loop.probability: 1` en una tarea cuyo marcador de bucle no tiene `loopMaximum`: el bucle nunca termina (R-LOOP-2); el lint cita `elements.<id>.loop.probability` y `core/` repite la comprobación antes del primer evento |
| `E-RESERVADO` | campo reservado (§15, texto exacto en R-RES-2) |

Textos exactos de los dos errores de R-CAL-11 (`packages/engine/src/scenario.ts` para el lint,
`packages/engine/src/core/sim.ts` para el guardia de `core/`, que no puede importar el validador),
en `en` y en `es`:

```
capacity by intervals and calendar are mutually exclusive; the calendar belongs in each slice (resources.<pool>.capacity).
E-CAPACIDAD-Y-CALENDARIO: capacity by intervals and calendar are mutually exclusive; the calendar belongs in each slice (<pool>).
E-REC-CAPACIDAD: <pool>: capacity must declare at least one slice.
E-REC-CAPACIDAD: <pool>: capacity must be an integer greater than or equal to 1.
```

```
la capacidad por intervalos y el calendario son excluyentes; el calendario va en cada tramo (resources.<pool>.capacity).
E-CAPACIDAD-Y-CALENDARIO: la capacidad por intervalos y el calendario son excluyentes; el calendario va en cada tramo (<pool>).
E-REC-CAPACIDAD: <pool>: la capacidad debe declarar al menos un tramo.
E-REC-CAPACIDAD: <pool>: la capacidad debe ser un entero mayor o igual que 1.
```

La primera línea es el `message` del problema que devuelve `validateScenario` (el `code` viaja
aparte, en su propio campo, como en el resto del lint); las tres siguientes son las excepciones de
`core/`, que sí llevan el código dentro del mensaje. El lint estático no emite `E-REC-CAPACIDAD`:
un `capacity` que no es entero ≥ 1 o una lista vacía los rechaza antes el esquema zod con su
mensaje genérico, y `E-REC-CAPACIDAD` es el guardia de `core/` para quien construye el escenario a
mano. Es el único desajuste que queda; ver el párrafo final de esta sección.

Textos exactos de los códigos del borde de error (ADR-033 § 1.6, §9.3): el `message` del lint, el
guardia de `core/`, el aviso del motor y la variante de `E-CAMPO-NO-APLICA`, en `en` y en `es`. La
suma se imprime como `String(Number(sum.toFixed(6)))` en los dos idiomas:

```
the error probabilities of the boundary events on <hostId> add up to <sum>, more than 1 (elements.<hostId>).
E-PROB-ERROR-SUMA: <hostId>: the error probabilities of its boundary events add up to <sum>, more than 1.
W-ERROR-SIN-PROBABILIDAD: <nodeId>: error boundary event without errorProbability; it never fires on <hostId>.
only accepted on an error boundary event (elements.<id>.errorProbability).
```

```
las probabilidades de error de los eventos adjuntos a <hostId> suman <sum>, más de 1 (elements.<hostId>).
E-PROB-ERROR-SUMA: <hostId>: las probabilidades de error de sus eventos adjuntos suman <sum>, más de 1.
W-ERROR-SIN-PROBABILIDAD: <nodeId>: evento de error adjunto sin errorProbability; nunca dispara sobre <hostId>.
solo se admite en un evento de error adjunto (elements.<id>.errorProbability).
```

`E-LIMITE-SIN-AVANCE` es un error de ejecución y puede ocurrir después de emitir callbacks; no es un error del validador estático.
Los demás errores de la tabla salen del lint (`validateScenario`) o del validador del IR, salvo
`E-CLAVE-DESCONOCIDA`, que lo caza el esquema cerrado antes del lint: el código va delante del
mensaje en la línea que imprime la CLI, y lo formatea `schemaIssueLines` (LILA-198).

Esos dos son **todos** los textos de `E-REC-CAPACIDAD` que emite `packages/engine/src`. Los dos
guardias internos de `core/calendar.ts` —`compileCapacity` sin tramos y `nextCapacityRise` con un
horario constante— son invariantes de la API de `core/`, inalcanzables desde un escenario (los caza
antes `assertSupportedResourceScenario`, y el segundo solo se llama con horario no constante), así
que lanzan **sin** código de catálogo. Antes lanzaban con `E-REC-CAPACIDAD` y sin pool: dos textos
que esta sección no recogía. La exhaustividad la fija un test (LILA-204).

Avisos (no abortan; viajan en `RunResult.warnings[]`, siempre con el id del elemento implicado y,
cuando se repiten por caso, con un contador agregado en vez de una línea por ocurrencia):

`W-MSGFLOW`, `W-COND`, `W-START-SIN-LLEGADAS`, `W-XOR-RESIDUO-COMPARTIDO`, `W-XOR-NORMALIZADA`,
`W-PROB-IGNORADA` (probabilidad declarada en una salida de AND o gateway basado en eventos,
R-AND-1/R-EVG-3; la variante `/event` del catálogo conserva el código público y explica que
enruta la carrera entre eventos), `W-OR-SIN-PROBABILIDAD`, `W-OR-VACIO`, `W-OR-JOIN-SIN-FORK`, `W-JOIN-BLOQUEADO`
(un token que quedó esperando en un join, R-OR-8/R-AND-4, o en un gateway basado en eventos cuyas
ramas no tienen tiempo, R-EVG-6: cada caso tiene su propio texto),
`W-TIMER-SIN-TIEMPO` (un timer intermedio sin `processingTime` retarda 0 segundos, R-EVT-2; como
rama de un gateway basado en eventos nunca dispara, R-EVG-5),
`W-BORDE-SIN-TIEMPO` (temporizador de borde sin `processingTime`: nunca
dispara sobre su host, interrumpa o no, R-BND-8; el host puede ser un subproceso, R-BND-19),
`W-ERROR-SIN-PROBABILIDAD` (borde de error sin `errorProbability`: nunca dispara, R-ERR-5), `W-MULTI-SIN-CARDINALIDAD` (tarea
multi-instancia sin `instances` ni un `loopCardinality` numérico: ejecuta una instancia, §4.2),
`W-TAREA-SIN-TIEMPO`, `W-NORMAL-NEGATIVA`, `W-USER-NORMALIZADA`,
`W-SIN-SEED`, `W-ELEMENTO-SIN-PARAMETROS`, `W-COND-INALCANZABLE` (un `flowTaken` que no puede
preceder a su gateway, R-COND-4), `W-OR-PROB-PARCIAL` (un OR con `probability` en algunas salidas
pero no en todas, R-OR-2), `W-UTILIZACION-MAYOR-UNO`, `W-PARSE`,
`W-XOR-DEFAULT-ROTO` (`bpmn:default` que apunta a un flujo inexistente: se ignora la marca
`isDefault`, texto exacto en §3 R-NOSOP-6, junto con los tres textos de `W-PARSE`),
`W-RECURSO-SATURADO`, `W-REPLICACIONES-SIN-OBSERVACIONES` (R-ARR-9).

`W-ELEMENTO-SIN-PARAMETROS` (R3, #360) solo avisa cuando falta la entrada de una tarea,
temporizador o start, o la de un XOR/OR divergente sin `probability` ni `conditions` no vacías
en ninguna salida. Un `probability: 0` cuenta como configuración. No avisa por finales,
terminate, AND, gateways de eventos ni gateways de paso/convergencia. Las reglas específicas
de probabilidades y los avisos de tiempo ausente siguen aplicándose; no cambia ningún cálculo.

`W-RECURSO-SATURADO` avisa de que un pool nunca alcanza estado estacionario: llega más trabajo
del que puede despachar y su cola crece con la duración de la corrida. Texto exacto, uno por pool
y por corrida:

```
W-RECURSO-SATURADO: <poolId>: the queue grows without settling (λ/μ·c ≈ X)
```

```
W-RECURSO-SATURADO: <poolId>: la cola crece sin estabilizarse (λ/μ·c ≈ X)
```

Cuando el aviso salta por la ocupación del pool y no por ρ (ver más abajo), el mismo código
imprime la variante que habla de ocupación, para que el número que muestra no contradiga a la
frase:

```
W-RECURSO-SATURADO: <poolId>: the queue grows without settling (utilization ≈ Y %)
```

```
W-RECURSO-SATURADO: <poolId>: la cola crece sin estabilizarse (ocupación ≈ Y %)
```

`λ/μ·c` es la notación de colas para la **forma** de la razón —llegadas sobre capacidad de
servicio— y no la carga teórica de la demanda que declara el escenario: las dos cantidades se leen
del log del horizonte simulado (la demanda atribuida al pool sobre las unidades que concedió, ver
más abajo), así que el número se mueve con la duración de la corrida y con el estrangulamiento que
el propio modelo produce. Las superficies que muestran el aviso lo dicen al lado, porque la
notación invita a la otra lectura *(#357)*; el texto de arriba no cambia.

La señal es **el pool lleno**: sin unidades libres suficientes para conceder, o sea con menos
disponibles que la menor `quantity` con que alguna tarea lo pide —un pool de `capacity` 3 pedido de
dos en dos está lleno con dos unidades ocupadas, porque la tercera no la puede tomar nadie—. El
umbral es del pool: si otra tarea pide ese mismo pool de una en una manda esa `quantity`, y
entonces la tarea que pide de dos en dos puede estar bloqueada sin que el pool cuente como lleno
—el aviso deja de salir, nunca sale de más—. Una
instancia en cola se atribuye solo a los pools que estuvieron llenos —tiempo de **reloj**: quien
conserva la unidad durante el cierre del calendario (R-CAL-8) tampoco la tiene libre— durante al
menos la mitad de su espera con el pool abierto (su `resourceWait`, ya sin el tiempo de calendario
cerrado, R-REC-8); con calendario el umbral es por tanto más laxo que en una corrida 24×7. Por eso
un pool ocioso atado por AND, que hereda la cola entera de la instancia (R-REC-4), y una
alternativa OR libre, en cuya cola la instancia también está (R-REC-6), llegan al criterio con
demanda cero: el aviso no puede contradecir a `resources[poolId].utilization`. Una OR reparte
además su demanda entre las alternativas que sí estaban llenas, porque consume exactamente una.

Sobre esa demanda atribuida se exige `ρ = demanda atribuida / unidades concedidas ≥ 1,1` **o**
`resources[poolId].utilization ≥ 0,9` y, además, una de estas dos: que la cola atribuida media en la segunda mitad de `[warmup, t_stop]` supere la
capacidad efectiva del pool (su `Σᵢ capacityᵢ × openTimeᵢ` de R-CAL-9 dividida entre sus propias
horas abiertas, o sea unidades y no unidades diluidas por el calendario) y sea al menos 1,5 veces
la de la primera mitad; **o** que las instancias atribuidas que seguían en cola al cortar sean al
menos el 25 % de las unidades concedidas **y** la cola de la segunda mitad no sea menor que la de
la primera —un lote de llegadas simultáneas (R-ARR-1) deja mucho pendiente al corte con la cola
**bajando**, y eso es trabajo despachándose, no falta de estado estacionario—. Las colas se
promedian sobre el tiempo en que el pool estuvo lleno, que es el único en que la cola de un pool
significa algo y deja fuera el `offHoursWait` sin tener que restarlo aparte. Una cola estacionaria larga no avisa: M/M/1 con
ρ = 0,8 tiene `Lq = 3,2` y sus dos mitades miden lo mismo.

La ocupación es la segunda puerta porque un pool que se **autoestrangula** frena su propia demanda
atribuida: cuando la mayoría de sus tareas van detrás de otra tarea servida por él mismo, la cola
de arriba es la que impide que el trabajo llegue, así que ρ se queda justo por debajo del umbral
mientras el pool está lleno el 95 % del tiempo y la cola crece corrida tras corrida. La ocupación
no distingue «justo al límite» de «el doble de lo que puede despachar», y por eso no decide sola:
sigue teniendo que cumplirse el crecimiento o el pendiente de arriba. *(prueba: #320)*

Con varias replicaciones la decisión se toma **una sola vez sobre la media** de esas cantidades, no
réplica a réplica: la saturación es una propiedad del pool y de la corrida, y deduplicar avisos
dejaría que una sola réplica que cruza un umbral por azar decidiera por las treinta. `X` es el ρ de
esa media, con un decimal; `Y` es la ocupación media en porcentaje entero.

Es un aviso, no un error: no cambia ninguna métrica. Lo que señala es que `resourceWait` y
`bottlenecks` de ese pool son números que crecen con la duración de la corrida y no son comparables
con los de un pool estable. *(prueba: LILA-191)*

`W-REPLICACIONES-SIN-OBSERVACIONES` avisa de que las estadísticas de tiempo de un sujeto se
observaron solo en algunas replicaciones (R-ARR-8/R-ARR-9, #356): un `task` o un `timer` que no es
de borde y no completó ninguna instancia, el proceso sin ningún caso completado, o un desenlace de
`process.byEndEvent` al que no llegó ningún caso. Sus estadísticas promedian entonces solo las
replicaciones donde ocurrió. Sale una vez por sujeto y por corrida, solo cuando `0 < n < R`, donde
`R` cuenta las replicaciones que incluye el top-level (también la parcial de una corrida cancelada)
y `n` las que observaron al sujeto; orden: nodos del IR, después el proceso, después los
desenlaces. `m = R − n`. Los tres conteos son enteros y se formatean antes de interpolarse, así que
los dos idiomas imprimen los mismos números. Textos exactos, `en` y `es`:

```
W-REPLICACIONES-SIN-OBSERVACIONES: <nodeId>: no instance completed in <m> of <R> replications; its time statistics average only the other <n>.
W-REPLICACIONES-SIN-OBSERVACIONES: process: no case completed in <m> of <R> replications; its cycle time, wait time, cost per case and service level average only the other <n>.
W-REPLICACIONES-SIN-OBSERVACIONES: <endId>: no case ended here in <m> of <R> replications; its time statistics average only the other <n>.
```

```
W-REPLICACIONES-SIN-OBSERVACIONES: <nodeId>: ninguna instancia se completó en <m> de <R> replicaciones; sus estadísticas de tiempo promedian solo las otras <n>.
W-REPLICACIONES-SIN-OBSERVACIONES: proceso: ningún caso se completó en <m> de <R> replicaciones; su tiempo de ciclo, su espera, su costo por caso y su nivel de servicio promedian solo las otras <n>.
W-REPLICACIONES-SIN-OBSERVACIONES: <endId>: ningún caso terminó aquí en <m> de <R> replicaciones; sus estadísticas de tiempo promedian solo las otras <n>.
```

Con `n = 1` los textos en español terminan en `solo la otra replicación` en vez de `solo las otras 1`.
`R ≥ 2` siempre (`0 < n < R`); una sola replicación diría `of 1 replication` / `de 1 replicación`.

Marcador de bucle (ADR-033 § 3, §4.1). `E-BUCLE-SIN-SALIDA`, `loop` en un elemento sin marcador de
bucle (`E-CAMPO-NO-APLICA`, variante `/solo-bucle`) y `W-BUCLE-SIN-PARAMETROS` tienen estos textos
exactos: la línea del lint del primer error (su `code` viaja en su propio campo), el guardia de
`core/`, la variante de `E-CAMPO-NO-APLICA` y el aviso, en `en` y en `es`:

```
a loop with probability 1 and no loopMaximum never ends (elements.<id>.loop.probability).
E-BUCLE-SIN-SALIDA: <taskId>: a loop with probability 1 and no loopMaximum never ends.
only accepted on a task with a loop marker (elements.<id>.loop).
W-BUCLE-SIN-PARAMETROS: <taskId>: loop marker with no loop in the scenario; it runs once.
```

```
un bucle con probabilidad 1 y sin loopMaximum nunca termina (elements.<id>.loop.probability).
E-BUCLE-SIN-SALIDA: <taskId>: un bucle con probabilidad 1 y sin loopMaximum nunca termina.
solo se admite en una tarea con marcador de bucle (elements.<id>.loop).
W-BUCLE-SIN-PARAMETROS: <taskId>: marcador de bucle sin loop en el escenario; se ejecuta una vez.
```

`core/` también lanza `E-BUCLE-SIN-SALIDA` con una `probability` mayor que 1 y sin tope, que el
lint reporta como `E-PROB-RANGO`: una divergencia lint/`core/` declarada más, además de las dos del párrafo final de esta sección. Un `loop` sin ninguno o con los dos de `count` y `probability`
es un error de esquema en `elements.<id>.loop`: `declare exactly one of count or probability` /
``declara exactamente uno de `count` o `probability` ``. El aviso sale cada vez que un token llega
a la tarea y se agrega como cualquier otro.

`W-START-SIN-LLEGADAS` salta solo cuando el `start` no declara **ni** `interTriggerTimer` **ni**
`triggerCount`: con `triggerCount` a solas hay llegadas (todas en `t = 0`, R-ARR-1) y no hay aviso.

`W-TAREA-SIN-TIEMPO` es la excepción a la línea por elemento: cuando el escenario no declara
**ningún** `processingTime`, el aviso es uno solo y lista los ids de todas las tareas (R-DEG-3,
LILA-198).

### Guardias internos

Once códigos del catálogo **no** están en las tablas de arriba porque no son defectos que un
modelo o un escenario puedan producir: son guardias de la API interna de `core/`, que solo saltan
cuando quien llama construye la entrada a mano y rompe un invariante. Señalan un error de
programación del consumidor, no algo que el usuario pueda corregir en su modelo, y por eso no
entran en la tabla de errores del usuario ni en la lista de avisos. Son:

| Código | Guardia |
|---|---|
| `E-REF-INEXISTENTE` | un nodo declara un flujo entrante o saliente que no está en el IR (`core/ir.ts`) |
| `E-REC-LIBERACION` | se libera una solicitud que no tiene asignación activa (`core/resources.ts`) |
| `E-REC-SOLICITUD-DUPLICADA` | se registra dos veces el mismo id de solicitud (`core/resources.ts`) |
| `E-REC-SIN-ASIGNACION` | una solicitud concedida se quedó sin pool (`core/resources.ts`) |
| `E-REC-ESTADO` | uso negativo en un pool (`core/resources.ts`) |
| `E-REPLICACIONES-INSUFICIENTES` | menos de 2 valores o replicaciones para el IC 95 % (`core/replications.ts`) |
| `E-REPLICACIONES-VACIAS` | no hay resultados que agregar (`core/run.ts`, `meanRunResults`) |
| `E-KPI-INCONSISTENTE` | dos replicaciones con distinto conjunto de KPI (`core/replications.ts`) |
| `E-KPI-NO-FINITO` | un KPI de una replicación no es finito (`core/replications.ts`) |
| `E-AGREGADO-NO-NUMERICO` | la estructura de métricas no es promediable (`core/run.ts`, `meanShape`) |
| `E-COMPARE-VACIO` | `compare()` sin ningún resultado (`core/compare.ts`) |

La lista vive también en el código, en `INTERNAL_CODES` (`packages/engine/src/messages/index.ts`),
y un test comprueba que esos once son exactamente los códigos del catálogo que esta sección no
documenta como públicos (LILA-211).

Los códigos de este catálogo son los que emite el código de hoy, con dos salvedades declaradas:
`E-REC-CAPACIDAD`, que el lint estático no emite (párrafo de arriba, LILA-164), y el par
`E-REF-DESCONOCIDA` / `E-CAL-DESCONOCIDO`, dos códigos para lo mismo según lo cace el lint o el
guardia de `core/` (unificarlos toca `core/`; ver R-CAL-10).

---

## 18. Regla → ticket que la prueba

| Regla | Qué fija | Ticket que la prueba |
|---|---|---|
| R-DURA-1, R-DURA-2 | segundos; `baseTimeUnit` solo presentación | LILA-013 |
| R-DURA-3 | dinero en `run.currency` | LILA-036 |
| R-DURA-4 | el `id` BPMN es la única clave | LILA-013, LILA-017 |
| R-DURA-5 | `elements` faltante = error, sobrante = aviso | LILA-013, LILA-042 |
| R-DURA-6 | pureza de `simulate` | LILA-029, LILA-032 |
| R-PERF-1 | toda variante de tarea → `task` | LILA-018 |
| R-PERF-2 | XOR convergente = mezcla sin espera | LILA-026 |
| R-PERF-3 | message flow ignorado | LILA-021, LILA-163 |
| R-PERF-4 | `conditionExpression` ignorada | LILA-021, LILA-163 |
| R-PERF-5 | varios starts | LILA-026 |
| R-NOSOP-1 … R-NOSOP-3 | texto exacto y catálogo de no soportados | LILA-021, LILA-163 |
| R-NOSOP-4, R-NOSOP-5 | no degradar; errores estructurales | LILA-021 |
| R-NOSOP-6 | avisos de bpmn-moddle: `E-PARSE-INCOMPLETO` / `W-PARSE` / `W-XOR-DEFAULT-ROTO` | LILA-185, LILA-196 |
| R-PLAN-1, R-PLAN-2, R-PLAN-5 | subproceso embebido aplanado | LILA-019 |
| R-PLAN-3 | subproceso sin tiempo propio | LILA-019 (`E-SUBPROC-PARAMETRO`: LILA-198) |
| R-PLAN-4 | call activity = tarea con tiempo global | LILA-019 |
| R-PLAN-6 | call activity que ejecuta el proceso al que llama | `packages/engine/test/call-expansion.test.ts` |
| R-LOOP-1 … R-LOOP-6 | marcador de bucle estándar en una tarea (ADR-033 § 3) | #700 (`packages/engine/test/loop-marker.test.ts`) |
| R-MI-1 … R-MI-6 | tarea multi-instancia, paralela y secuencial (ADR-033) | #701 (`packages/engine/test/multi-instance.test.ts`) |
| R-TOK-1 | reloj en segundos desde `run.start` | LILA-037 |
| R-TOK-2 | caso = conjunto de tokens | LILA-026 |
| R-TOK-3 | heap `(t, seq)` | LILA-023, LILA-030 |
| R-TOK-4 | tránsito instantáneo y `flows.count` | LILA-028 |
| R-TOK-5, R-TOK-6 | `enabled`/`started`/`ended`; identidad y lifecycle parcial | LILA-033, LILA-037 |
| R-TOK-7 | presupuesto por caso sin avance temporal | #368 |
| R-XOR-1 … R-XOR-5, R-XOR-7 | XOR: equitativo, residuo al default, normalización, sorteo | LILA-026 (normalización y avisos: LILA-042) |
| R-XOR-6, R-XOR-8 | rango y ubicación de `probability` | LILA-013, LILA-042, LILA-198 |
| R-COND-1 … R-COND-5 | ruteo condicionado al desenlace previo del caso (ADR-028) | E22 (`packages/engine/test/conditions.test.ts`) |
| R-OR-1 … R-OR-7 | OR fork/join, emparejamiento y loops | LILA-026 |
| R-OR-8 | tokens huérfanos al parar | LILA-026, LILA-028 |
| R-AND-1 … R-AND-6 | AND fork/join, contador `(caso, join)`, loops | LILA-026 |
| R-EVT-1 … R-EVT-2 | timer = retardo sin recurso | LILA-026 (`E-TIMER-RECURSO`: LILA-198) |
| R-EVT-3 | timer 24×7 salvo calendario propio | LILA-041 |
| R-EVT-4 | end consume token; caso termina con 0 tokens | LILA-026, LILA-028 |
| R-EVT-5, R-EVT-6 | terminate | LILA-026 |
| R-BND-1 … R-BND-9 | temporizador de borde interruptor | #81 |
| R-BND-10 … R-BND-14 | temporizador de borde no interruptor | #81 |
| R-BND-15 … R-BND-19 | temporizador de borde sobre un subproceso embebido (ADR-033) | #702 (`packages/engine/test/error-boundary-subprocess.test.ts`) |
| R-ERR-1 … R-ERR-5 | evento de error adjunto a una tarea o a un subproceso (ADR-033) | #702 (`packages/engine/test/error-boundary-subprocess.test.ts`) |
| R-EVG-1 … R-EVG-7 | gateway basado en eventos con ramas de tiempo y de mensaje | #81 (`packages/engine/test/event-gateway.test.ts`) |
| R-MSG-1, R-MSG-2, R-THR-1 … R-THR-3 | inicio y fin de mensaje; evento intermedio de lanzamiento *none* y de mensaje (ADR-033) | #698 (`packages/engine/test/message-throw-events.test.ts`) |
| R-MSG-3 | evento intermedio de captura de mensaje suelto, una espera con su propio tiempo | `packages/engine/test/message-catch-event.test.ts` |
| R-ARR-1 … R-ARR-5 | llegadas y parada (`duration` \| `triggerCount`, lo primero) | LILA-026 (`triggerCount` sin timer: LILA-186) |
| R-ARR-6 | llegadas con calendario | LILA-041 |
| R-ARR-7 | warmup | LILA-027 |
| R-ARR-8 | replicaciones e IC 95 %; `n` y KPI condicionales | LILA-027, #356 |
| R-ARR-9, R-ARR-10 | agregado público y cancelación | LILA-029, #356 |
| R-ARR-11 | una parte del proceso de la que un caso nunca puede salir, sin `run.duration` | #727 |
| R-ARR-12 | fases de llegada | `packages/engine/test/arrival-phases.test.ts` |
| R-REC-1 … R-REC-3 | pools, defaults y FIFO `(enabled, seq)` | LILA-033 (defaults: LILA-013) |
| R-REC-4, R-REC-5 | AND atómico sin retención parcial; sin deadlock | LILA-034 |
| R-REC-6 | selección OR | LILA-035 |
| R-REC-7 | ocupación/liberación, sin apropiación | LILA-033 |
| R-REC-8 | `resourceWait = started − enabled − offHoursWait` | LILA-036, LILA-041 |
| R-REC-9, R-REC-10 | pool duplicado; qué elementos admiten recursos | LILA-013, LILA-021 |
| R-REC-11 | filas planas por asignación y sentinel sin recurso | LILA-033, LILA-037 |
| `W-RECURSO-SATURADO` | pool sin estado estacionario: cola atribuida solo a los pools que estuvieron llenos, decidida sobre la media de las réplicas | LILA-191 |
| R-CAL-1, R-CAL-2, R-CAL-3 | patrón semanal, intervalos (`to > from`, `to` admite `24:00`), primitivas y derivadas | LILA-040 (`24:00`: LILA-041) |
| R-CAL-4 … R-CAL-8 | arranque en horario abierto, pausa/reanudación, `offHoursWait` | LILA-041 (caso 17:30: LILA-040) |
| R-CAL-9 | utilización atribuible a la cohorte sobre horas disponibles; puede superar 1 sin apropiación (`Σᵢ capacityᵢ × openTimeᵢ` en `[warmup, t_stop]`) | LILA-041, LILA-036, LILA-204 (denominador por tramos: LILA-164) |
| R-CAL-10 | matriz recurso × calendario y calendario por defecto | LILA-041, LILA-042 |
| R-CAL-11 | capacidad por turno dentro de un mismo pool (unión, suma, cierre y validación) | LILA-164 |
| R-CAL-12 … R-CAL-15 | recurrencia mensual y anual, festivos y el límite del offset fijo (sin DST) | #82 (LILA-082) |
| R-COST-1 … R-COST-4 | costos por elemento, recurso, fila y caso | LILA-036 (fila del log: LILA-037) |
| R-COST-5, R-COST-6 | costos ausentes = 0; esperar no cuesta | LILA-013, LILA-036 |
| R-DEG-1 | sin recursos ⇒ capacidad infinita, bit a bit igual a M1 | LILA-039 |
| R-DEG-2 | sin calendarios ⇒ 24×7, igual a M2 (bytes en linux/x64; ver R-DET-6) | LILA-043 (motor: LILA-041) |
| R-DEG-3 … R-DEG-5 | defaults neutros | LILA-042, LILA-013 (aviso agregado y `W-SIN-SEED`: LILA-198) |
| R-RES-1 … R-RES-4 | campos reservados y su texto de error | LILA-013 (`null` de `extends`: LILA-014; `E-CLAVE-DESCONOCIDA`: LILA-198) |
| R-DET-1 | orden explícito en eventos y colas | LILA-030, LILA-023 |
| R-DET-2, R-DET-3 | stream por elemento; common random numbers | LILA-024 (what-if: LILA-038) |
| R-DET-4, R-DET-7 | consumo de uniformes y las 14 distribuciones | LILA-025 |
| R-DET-5, R-DET-6 | sin `Math.random`/`Date`; bytes idénticos por plataforma y arquitectura | LILA-032, LILA-030, LILA-043 |
| §2 a §14 en conjunto | paridad con los ejemplos oficiales de Bizagi (niveles 1–4, ±5 %) | LILA-044 |
| §11 + §12 | validación numérica contra M/M/1 y Erlang-C | LILA-050, LILA-011 |

---

## 19. Lo que este documento **no** decide

- Nombres de columna y unidades del `RunResult`, del event log y del CSV: `docs/RESULTS_FORMAT.md`
  (LILA-005) y `docs/BIZAGI_PARITY.md` (LILA-007).
- Forma exacta del JSON del escenario, defaults del esquema y mapeo a BPSim 2.0 / qbp / Bizagi:
  `docs/SCENARIO_FORMAT.md` (LILA-004).
- Namespace `lila:` y política de ids: `docs/BPMN_EXTENSION.md` (LILA-006).
