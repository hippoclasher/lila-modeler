/**
 * R-PLAN-6: a call activity marked `lila:expand="true"` runs the process it calls, in place, as an
 * embedded sub-process would. The called process comes from the same `.lila` (`ParseBpmnOptions.
 * called`); without it, or without the mark, a call activity stays a task with its own duration
 * (R-PLAN-4).
 *
 * The expansion is done on the text of the XML, before bpmn-moddle reads it: each marked
 * `callActivity` becomes a `subProcess` with the same id, name, incoming and outgoing flows, and
 * the flow elements of the called process inside it. Everything after that (flattening, R-PLAN-1
 * to R-PLAN-5) is the embedded sub-process's, so a process called once runs exactly as if it had
 * been drawn embedded with the same ids.
 *
 * The elements of an expanded process keep their ids. Where the same process is expanded at more
 * than one call activity of the run, or one of its ids is already taken in the run, every id of
 * that copy is qualified with the call activity's id: `<callActivityId>__<id>`. `qualified` maps
 * each qualified id back to the id in the called model, which is how a scenario entry for that id
 * reaches every copy (`withCalledParameters`).
 */

export const BPMN_NS = 'http://www.omg.org/spec/BPMN/20100524/MODEL';
export const LILA_NS = 'https://lila-modeler.org/schema/bpmn/1';
/** Separator of a qualified id: valid in an XML NCName, unlike `/`. */
export const QUALIFIER = '__';

/** Why a marked call activity was not expanded. */
export interface CallProblem {
  /** Id of the call activity, as it is in the run (qualified when its copy is). */
  id: string;
  kind: 'sin-proceso' | 'ciclo' | 'marcador';
  /** The `calledElement`, without a prefix. */
  processId: string;
}

export interface CallExpansion {
  xml: string;
  /** `qualified id -> id in the called model`, for the copies that were qualified. */
  qualified: Record<string, string>;
  /** `call activity id -> called process id`, for every call activity that was expanded. */
  expanded: Record<string, string>;
  problems: CallProblem[];
}

const ATTRIBUTE = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const DECLARATION = /\sxmlns(?::([\w.-]+))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const DEFINITIONS = /<(?:[\w.-]+:)?definitions\b(?:[^>"']|"[^"]*"|'[^']*')*>/;
const REFERENCE_ATTRIBUTES = new Set(['id', 'sourceRef', 'targetRef', 'default', 'attachedToRef', 'dataObjectRef', 'dataStoreRef']);

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function attributesOf(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of tag.matchAll(ATTRIBUTE)) out.set(m[1]!, m[2] ?? m[3] ?? '');
  return out;
}

/** `namespace URI -> prefix` ('' for the default namespace) declared on `definitions`. */
function declarations(xml: string): Map<string, string> {
  const out = new Map<string, string>();
  const tag = xml.match(DEFINITIONS)?.[0] ?? '';
  for (const m of tag.matchAll(DECLARATION)) {
    const uri = m[2] ?? m[3] ?? '';
    if (!out.has(uri)) out.set(uri, m[1] ?? '');
  }
  return out;
}

function qname(prefix: string, local: string): string {
  return prefix === '' ? local : `${prefix}:${local}`;
}

function xsdTrue(raw: string | undefined): boolean {
  return raw !== undefined && ['true', '1'].includes(raw.trim());
}

/** The flow elements of process `processId` in `xml`, lane sets left out, or `undefined`. */
function processBody(xml: string, processId: string): { body: string; prefixes: Map<string, string> } | undefined {
  const prefixes = declarations(xml);
  const p = prefixes.get(BPMN_NS);
  if (p === undefined) return undefined;
  const open = new RegExp(`<${escapeRegex(qname(p, 'process'))}\\b((?:[^>"']|"[^"]*"|'[^']*')*?)(/?)>`, 'g');
  for (const m of xml.matchAll(open)) {
    if (attributesOf(m[1] ?? '').get('id') !== processId) continue;
    if (m[2] === '/') return { body: '', prefixes };
    const start = m.index! + m[0].length;
    const end = xml.indexOf(`</${qname(p, 'process')}>`, start);
    if (end < 0) return undefined;
    let body = xml.slice(start, end);
    // Lanes belong to the called process's own diagram, not to the sub-process it becomes.
    const laneOpen = new RegExp(`<${escapeRegex(qname(p, 'laneSet'))}\\b(?:[^>"']|"[^"]*"|'[^']*')*?(/?)>`);
    for (let lm = body.match(laneOpen); lm !== null; lm = body.match(laneOpen)) {
      const from = lm.index!;
      const close = `</${qname(p, 'laneSet')}>`;
      const to = lm[1] === '/' ? from + lm[0].length : body.indexOf(close, from) + close.length;
      body = body.slice(0, from) + body.slice(to);
    }
    return { body, prefixes };
  }
  return undefined;
}

/**
 * Rewrites the prefixes of `body` (declared as `from`) to the caller's (`to`), adding to `extra`
 * the declarations the caller lacks.
 */
function renamePrefixes(body: string, from: Map<string, string>, to: Map<string, string>, extra: Map<string, string>): string {
  let out = body;
  for (const [uri, prefix] of from) {
    let target = to.get(uri) ?? extra.get(uri);
    if (target === undefined) {
      const taken = new Set([...to.values(), ...extra.values()]);
      target = prefix;
      for (let i = 2; target === '' || taken.has(target); i += 1) target = `${prefix || 'ns'}${i}`;
      extra.set(uri, target);
    }
    if (target === prefix) continue;
    if (prefix === '') {
      // Unprefixed tags of the called file are in its default namespace.
      out = out.replace(/<(\/?)(?![\w.-]+:)([A-Za-z_][\w.-]*)/g, `<$1${target}:$2`);
    } else {
      const p = escapeRegex(prefix);
      out = out
        .replace(new RegExp(`<(/?)${p}:`, 'g'), target === '' ? '<$1' : `<$1${target}:`)
        .replace(new RegExp(`(\\s)${p}:([\\w.-]+\\s*=)`, 'g'), target === '' ? '$1$2' : `$1${target}:$2`)
        .replace(new RegExp(`(\\sxsi:type\\s*=\\s*["'])${p}:`, 'g'), target === '' ? '$1' : `$1${target}:`);
    }
  }
  return out;
}

function idsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\sid\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out.push(m[1] ?? m[2] ?? '');
  return out;
}

/** Prefixes every id of `text`, and every reference to one, with `prefix`. */
function qualify(text: string, ids: ReadonlySet<string>, prefix: string): string {
  return text
    .replace(/(\s)([\w.:-]+)(\s*=\s*)(?:"([^"]*)"|'([^']*)')/g, (all, space: string, name: string, eq: string, dq?: string, sq?: string) => {
      const value = dq ?? sq ?? '';
      const local = name.includes(':') ? name.slice(name.indexOf(':') + 1) : name;
      if (!REFERENCE_ATTRIBUTES.has(local) || name.startsWith('xmlns') || !ids.has(value)) return all;
      return `${space}${name}${eq}"${prefix}${value}"`;
    })
    .replace(/>([^<>]+)</g, (all, inner: string) => (ids.has(inner.trim()) ? `>${prefix}${inner.trim()}<` : all));
}

interface Context {
  bpmn: string;
  lila: string | undefined;
  callerPrefixes: Map<string, string>;
  extra: Map<string, string>;
  called: ReadonlyMap<string, string>;
  /** How many times each process is expanded in the whole run (first pass). */
  counts: Map<string, number>;
  /** Every id of the run so far: the caller's and those of the copies already inserted. */
  taken: Set<string>;
  qualifyAll: boolean;
  problems: CallProblem[];
  expanded: Record<string, string>;
}

function expandIn(text: string, ctx: Context, stack: readonly string[]): { text: string; qualified: Record<string, string> } {
  if (ctx.lila === undefined) return { text, qualified: {} };
  const tag = qname(ctx.bpmn, 'callActivity');
  const open = new RegExp(`<${escapeRegex(tag)}\\b((?:[^>"']|"[^"]*"|'[^']*')*?)(/?)>`, 'g');
  const expandAttr = qname(ctx.lila, 'expand');
  let out = '';
  let cursor = 0;
  const qualified: Record<string, string> = {};
  for (const m of text.matchAll(open)) {
    if (m.index! < cursor) continue;
    const attrs = attributesOf(m[1] ?? '');
    if (!xsdTrue(attrs.get(expandAttr))) continue;
    const id = attrs.get('id') ?? '';
    const raw = attrs.get('calledElement') ?? '';
    const processId = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : raw;
    const close = `</${tag}>`;
    const end = m[2] === '/' ? m.index! + m[0].length : text.indexOf(close, m.index!) + close.length;
    const inner = m[2] === '/' ? '' : text.slice(m.index! + m[0].length, end - close.length);
    if (new RegExp(`<${escapeRegex(ctx.bpmn ? `${ctx.bpmn}:` : '')}(standardLoopCharacteristics|multiInstanceLoopCharacteristics)\\b`).test(inner)) {
      ctx.problems.push({ id, kind: 'marcador', processId });
      continue;
    }
    if (stack.includes(processId)) {
      ctx.problems.push({ id, kind: 'ciclo', processId });
      continue;
    }
    const source = ctx.called.get(processId);
    const found = source === undefined ? undefined : processBody(source, processId);
    if (found === undefined) {
      ctx.problems.push({ id, kind: 'sin-proceso', processId });
      continue;
    }
    ctx.counts.set(processId, (ctx.counts.get(processId) ?? 0) + 1);
    let body = renamePrefixes(found.body, found.prefixes, ctx.callerPrefixes, ctx.extra);
    const nested = expandIn(body, ctx, [...stack, processId]);
    body = nested.text;
    const local: Record<string, string> = { ...nested.qualified };
    const ids = new Set(idsIn(body));
    const clash = [...ids].some((i) => ctx.taken.has(i));
    if (ctx.qualifyAll ? (ctx.counts.get(`#${processId}`) ?? 0) > 1 || clash : clash) {
      const prefix = `${id}${QUALIFIER}`;
      body = qualify(body, ids, prefix);
      for (const i of ids) {
        const base = local[i] ?? i;
        delete local[i];
        local[`${prefix}${i}`] = base;
      }
    }
    for (const i of idsIn(body)) ctx.taken.add(i);
    Object.assign(qualified, local);
    ctx.expanded[id] = processId;
    const name = attrs.get('name');
    const nameAttr = name === undefined ? '' : ` name="${name.replace(/"/g, '&quot;')}"`;
    out += text.slice(cursor, m.index!) + `<${qname(ctx.bpmn, 'subProcess')} id="${id}"${nameAttr}>${inner}${body}</${qname(ctx.bpmn, 'subProcess')}>`;
    cursor = end;
  }
  return { text: out + text.slice(cursor), qualified };
}

/**
 * Expands the call activities of `xml` marked `lila:expand="true"` (R-PLAN-6). `called` maps a BPMN
 * process id to the XML of the model that declares it (the other processes of the `.lila`).
 */
export function expandCallActivities(xml: string, called: ReadonlyMap<string, string>): CallExpansion {
  const callerPrefixes = declarations(xml);
  const bpmn = callerPrefixes.get(BPMN_NS);
  const lila = callerPrefixes.get(LILA_NS);
  const none: CallExpansion = { xml, qualified: {}, expanded: {}, problems: [] };
  if (bpmn === undefined || lila === undefined) return none;
  const base = (): Context => ({
    bpmn, lila, callerPrefixes, extra: new Map(), called, counts: new Map(), taken: new Set(idsIn(xml)),
    qualifyAll: false, problems: [], expanded: {},
  });
  // First pass: how many times each process is expanded in the whole run.
  const first = base();
  expandIn(xml, first, []);
  if (Object.keys(first.expanded).length === 0 && first.problems.length === 0) return none;
  const ctx = base();
  ctx.qualifyAll = true;
  for (const [processId, n] of first.counts) ctx.counts.set(`#${processId}`, n);
  const { text, qualified } = expandIn(xml, ctx, []);
  let result = text;
  if (ctx.extra.size > 0) {
    const declared = [...ctx.extra].map(([uri, prefix]) => ` xmlns:${prefix}="${uri}"`).join('');
    result = result.replace(DEFINITIONS, (tag) => tag.replace(/(\/?>)$/, `${declared}$1`));
  }
  return { xml: result, qualified, expanded: ctx.expanded, problems: ctx.problems };
}

/** `BPMN process id -> model XML` for the processes of a project other than `exceptXml`'s. */
export function calledModels(models: Iterable<string>, processIdsOf: (xml: string) => string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const xml of models) for (const id of processIdsOf(xml)) if (!out.has(id)) out.set(id, xml);
  return out;
}


/**
 * The ids of the call activities of `xml` that run one of the processes `ids` in place
 * (`lila:expand="true"`, whatever its prefix). A pattern over the text, as `processIds`.
 */
export function inPlaceCallers(xml: string, ids: readonly string[]): string[] {
  const out: string[] = [];
  const markup = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  for (const [tag] of markup.matchAll(/<(?:[\w.-]+:)?callActivity\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)) {
    const attrs = attributesOf(tag);
    const raw = attrs.get('calledElement')?.trim() ?? '';
    const target = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : raw;
    const marked = [...attrs].some(([key, value]) => key.endsWith(':expand') && xsdTrue(value));
    if (marked && target !== '' && ids.includes(target)) out.push(attrs.get('id') ?? '');
  }
  return out;
}
