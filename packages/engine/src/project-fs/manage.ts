/**
 * Renaming and deleting the processes and scenarios of a `.lila` (#634): what `rename_process`,
 * `delete_process`, `rename_scenario` and `delete_scenario` (MCP) and `lila process rename|delete`
 * and `lila scenario rename|delete` (CLI) do. Both are thin layers over these four functions.
 *
 * The renames and the last-process rule follow the app (`App.tsx` `renombrarProceso`/`borrarProceso`,
 * `SelectorEscenario.tsx`); the app has no scenario delete, and the `calledElement` and `extends`
 * refusals are this module's own (#634), so a delete never leaves a dangling reference:
 *
 * - A process is renamed by its `name`; its slug never changes. A one-process project has no
 *   process name of its own (it is written as version 1, named after the project), so a rename is
 *   refused there.
 * - The last process cannot be deleted, and neither can one that a call activity of another process
 *   names in its `calledElement`. Its scenarios and runs go with it. Deleting down to one process
 *   writes a version 1 archive (`withProcesses`).
 * - A scenario is renamed by its `"name"`; its entry stays. Its revision goes up, and so do those
 *   of the scenarios that extend it, as in the app (`nextScenarioRevisions`). A name another
 *   scenario of the process already answers to is refused: `findLilaScenario` would no longer find
 *   one scenario by it.
 * - The last scenario of a process cannot be deleted, and neither can one other scenarios extend.
 *   R-PLAN-6: a process another process runs in place (a call activity with `lila:expand`) may lose
 *   its last one, because the caller's scenarios give its parameters.
 *   Its runs and its revision go with it.
 *
 * Every refusal throws before anything is written. Every write goes through `writeLilaProject`
 * (atomic, under the cross-process lock, refused when the file changed since it was read); every
 * other process is carried through unchanged, and nothing is written on a dry run.
 */
import { agentToolMessages, type Locale } from '../messages/index.js';
import { processesOf, processIds, withProcesses, type ProcessDocument, type ProjectDocument } from '../project/index.js';
import { resolveScenarioPath } from '../scenario.js';
import { findLilaScenario, lilaWritten, openLilaProcess, writeLilaProject, type LilaProcess } from './input.js';
import { BASE_SCENARIO } from './outline.js';

interface ManageTarget {
  /** Path to the `.lila`; it must exist. */
  readonly file: string;
  readonly dryRun?: boolean | undefined;
  readonly locale?: Locale | undefined;
}

/** What every operation returns. */
interface ManageResult {
  /** Absolute path of the `.lila`, `/`-separated. */
  readonly file: string;
  readonly dryRun: boolean;
  /** `true` when the `.lila` was saved. */
  readonly written: boolean;
  /** One line for a person: what was (or would be) done. */
  readonly summary: string;
  readonly notes: readonly string[];
}

export interface RenameLilaProcessRequest extends ManageTarget {
  /** Slug of the process. */
  readonly process: string;
  readonly name: string;
}

export interface RenameLilaProcessResult extends ManageResult {
  /** Slug of the process; a rename never changes it. */
  readonly process: string;
  readonly before: string;
  readonly after: string;
}

export interface DeleteLilaProcessRequest extends ManageTarget {
  /** Slug of the process. */
  readonly process: string;
}

export interface DeleteLilaProcessResult extends ManageResult {
  /** Slug of the deleted process. */
  readonly process: string;
  readonly name: string;
  /** The scenario entries that went with it. */
  readonly removedScenarios: readonly string[];
  /** The ids of the stored runs that went with it. */
  readonly removedRuns: readonly string[];
  /** Every slug of the project after the write (or, on a dry run, after it would be), in tab order. */
  readonly slugs: readonly string[];
}

export interface RenameLilaScenarioRequest extends ManageTarget {
  /** Slug of the process; implicit when the `.lila` holds one. */
  readonly process?: string | undefined;
  /** The scenario: its entry name (with or without `.scenario.json`) or its `"name"`. */
  readonly scenario: string;
  readonly name: string;
}

export interface RenameLilaScenarioResult extends ManageResult {
  /** Slug of the process, as it is in the file after the write (on a dry run, as it is now). */
  readonly process: string;
  /** The entry name; a rename never changes it. */
  readonly entry: string;
  /** Its `"name"` before, or `null` when it had none. */
  readonly before: string | null;
  readonly after: string;
  /** Its revision after the write. */
  readonly revision: number;
}

export interface DeleteLilaScenarioRequest extends ManageTarget {
  /** Slug of the process; implicit when the `.lila` holds one. */
  readonly process?: string | undefined;
  /** The scenario: its entry name (with or without `.scenario.json`) or its `"name"`. */
  readonly scenario: string;
}

export interface DeleteLilaScenarioResult extends ManageResult {
  /** Slug of the process, as it is in the file after the write (on a dry run, as it is now). */
  readonly process: string;
  readonly entry: string;
  /** The ids of the stored runs of the scenario, removed with it. */
  readonly removedRuns: readonly string[];
}

/** The name, trimmed; an empty one is refused. */
function newName(name: string, locale: Locale): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (trimmed === '') throw new Error(agentToolMessages(locale).manageEmptyName());
  return trimmed;
}

/** `input`'s project with `process` replaced by `change(process)`; the other processes unchanged. */
function withProcess(input: LilaProcess, change: (process: ProcessDocument) => ProcessDocument): ProjectDocument {
  return withProcesses(
    input.document,
    processesOf(input.document).map((p) => (p.slug === input.process.slug ? change(p) : p)),
  );
}

/** Writes `next` unless `dryRun`; returns the slug of `input`'s process in the file after it. */
async function save(input: LilaProcess, next: ProjectDocument, dryRun: boolean, locale: Locale): Promise<string> {
  // #613: a one-process version 2 archive is written as version 1, and its slug follows its name.
  // A dry run reports the slug as it is now, as `edit_process` and `import_scenario_sheet` do.
  if (dryRun) return input.process.slug;
  return lilaWritten(input, await writeLilaProject(input, next, locale)).slug;
}

/** Renames a process of `file` (see the header). Throws, writing nothing, on a refusal. */
export async function renameLilaProcess(request: RenameLilaProcessRequest): Promise<RenameLilaProcessResult> {
  const locale = request.locale ?? 'en';
  const T = agentToolMessages(locale);
  const dryRun = request.dryRun === true;
  const input = await openLilaProcess(request.file, { process: request.process, locale });
  if (input.slugs.length < 2) throw new Error(T.manageSingleProcess(input.file));
  const after = newName(request.name, locale);
  const before = input.process.name;
  const changed = after !== before;
  if (changed) await save(input, withProcess(input, (p) => ({ ...p, name: after })), dryRun, locale);
  return {
    file: input.file,
    dryRun,
    written: changed && !dryRun,
    process: input.process.slug,
    before,
    after,
    summary: changed ? T.processRenamed(dryRun, input.process.slug, before, after, input.file) : T.manageNoChange(),
    notes: [],
  };
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

/** An attribute value with its entity and character references decoded (`&amp;`, `&#38;`, `&#x26;`). */
function unescapeXml(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(lt|gt|quot|apos|amp));/g, (whole, dec?: string, hex?: string, named?: string) => {
    if (named !== undefined) return NAMED_ENTITIES[named]!;
    const code = dec !== undefined ? Number(dec) : Number.parseInt(hex!, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** The attributes of a start tag, by qualified name; a quoted value may hold `>` or another `name="…"`. */
function attributesOf(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const [, name, quoted] of tag.matchAll(/\s([\w.:-]+)\s*=\s*("[^"]*"|'[^']*')/g)) {
    if (!attributes.has(name!)) attributes.set(name!, unescapeXml(quoted!.slice(1, -1)));
  }
  return attributes;
}

/**
 * The call activities of `xml` whose `calledElement` is one of `ids`, as `id (name)`. A pattern over
 * the XML, as `processIds`, with comments and CDATA left out and quoted values read whole: a
 * `tns:Process_B` names `Process_B`, as on the app's double-click.
 */
function callersOf(xml: string, ids: readonly string[], onlyInPlace = false): string[] {
  const callers: string[] = [];
  const markup = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  for (const [tag] of markup.matchAll(/<(?:[\w.-]+:)?callActivity\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)) {
    const attributes = attributesOf(tag);
    const target = attributes.get('calledElement')?.trim() ?? '';
    if (target === '' || !(ids.includes(target) || ids.includes(target.slice(target.lastIndexOf(':') + 1)))) continue;
    // R-PLAN-6: `lila:expand` (whatever the prefix) marks a call activity that runs the process in place.
    if (onlyInPlace && ![...attributes].some(([key, value]) => key.endsWith(':expand') && ['true', '1'].includes(value.trim()))) continue;
    const id = attributes.get('id') ?? '';
    const name = attributes.get('name')?.trim() ?? '';
    callers.push(name === '' ? id : `${id} (${name})`);
  }
  return callers;
}

/** Deletes a process of `file` with its scenarios and runs (see the header). Throws, writing nothing, on a refusal. */
export async function deleteLilaProcess(request: DeleteLilaProcessRequest): Promise<DeleteLilaProcessResult> {
  const locale = request.locale ?? 'en';
  const T = agentToolMessages(locale);
  const dryRun = request.dryRun === true;
  const input = await openLilaProcess(request.file, { process: request.process, locale });
  const deleted = input.process;
  if (input.slugs.length < 2) throw new Error(T.manageLastProcess(deleted.slug, input.file));
  const all = processesOf(input.document);
  const ids = processIds(deleted.model.xml);
  const callers = all
    .filter((p) => p.slug !== deleted.slug)
    .flatMap((p) => callersOf(p.model.xml, ids).map((caller) => `${p.slug}/${caller}`));
  if (callers.length > 0) throw new Error(T.manageProcessCalled(deleted.slug, callers.join(', ')));
  // #725: the scenarios and runs it could not read are kept as they are; deleting would lose them.
  const prefix = `processes/${deleted.slug}/`;
  const unreadable = (input.document.problems ?? [])
    .map((p) => p.file)
    .filter((file) => file.startsWith(prefix) && /^(?:[^/]+\.scenario\.json|runs\/[^/]+\.result\.json)$/.test(file.slice(prefix.length)));
  if (unreadable.length > 0) throw new Error(T.manageProcessHoldsUnreadable(deleted.slug, unreadable.join(', ')));
  const rest = all.filter((p) => p.slug !== deleted.slug);
  const next = withProcesses(input.document, rest);
  // Written with the survivor's slug (`repository`; the bytes are the same version 1 archive), so
  // the entries it kept as is move to the root with it (#725, `encodeLila`).
  if (!dryRun) await writeLilaProject(input, withProcesses(input.document, rest, { repository: true }), locale);
  // Down to one process the project is version 1, whose process is named after the project.
  const slugs = processesOf(next).map((p) => p.slug);
  const removedScenarios = Object.keys(deleted.scenarios).sort();
  const removedRuns = deleted.runs.map((run) => run.id);
  return {
    file: input.file,
    dryRun,
    written: !dryRun,
    process: deleted.slug,
    name: deleted.name,
    removedScenarios,
    removedRuns,
    slugs,
    summary: T.processDeleted(dryRun, deleted.slug, deleted.name, input.file, removedScenarios.length, removedRuns.length),
    notes: rest.length === 1 ? [T.manageOneProcessLeft(rest[0]!.name, slugs[0]!)] : [],
  };
}

/** The scenarios of `scenarios` whose `extends` is `entry`. */
function childrenOf(scenarios: ProcessDocument['scenarios'], entry: string): string[] {
  return Object.keys(scenarios)
    .sort()
    .filter((name) => {
      const parent = scenarios[name]?.['extends'];
      return name !== entry && typeof parent === 'string' && resolveScenarioPath(name, parent) === entry;
    });
}

/** `entry` and every scenario that extends it, directly or not. */
function withDescendants(scenarios: ProcessDocument['scenarios'], entry: string): Set<string> {
  const affected = new Set([entry]);
  const pending = [entry];
  while (pending.length > 0) {
    for (const child of childrenOf(scenarios, pending.pop()!)) {
      if (affected.has(child)) continue;
      affected.add(child);
      pending.push(child);
    }
  }
  return affected;
}

/** Renames a scenario of a process of `file` (see the header). Throws, writing nothing, on a refusal. */
export async function renameLilaScenario(request: RenameLilaScenarioRequest): Promise<RenameLilaScenarioResult> {
  const locale = request.locale ?? 'en';
  const T = agentToolMessages(locale);
  const dryRun = request.dryRun === true;
  const input = await openLilaProcess(request.file, { process: request.process, locale });
  const entry = findLilaScenario(input, request.scenario, locale);
  const after = newName(request.name, locale);
  const { scenarios, scenarioRevisions } = input.process;
  const own = scenarios[entry]!['name'];
  const before = typeof own === 'string' ? own : null;
  const changed = after !== before;
  // Any other scenario `findLilaScenario` would find by this name: by its entry, or by its "name".
  const other = Object.keys(scenarios)
    .sort()
    .find((name) => name !== entry && (name === after || name === `${after}.scenario.json` || scenarios[name]?.['name'] === after));
  if (changed && other !== undefined) throw new Error(T.manageScenarioNameTaken(after, other));
  let slug = input.process.slug;
  let revision = scenarioRevisions[entry] ?? 0;
  if (changed) {
    const revisions = { ...scenarioRevisions };
    for (const name of withDescendants(scenarios, entry)) revisions[name] = (scenarioRevisions[name] ?? 0) + 1;
    revision = revisions[entry]!;
    const next = withProcess(input, (p) => ({
      ...p,
      scenarios: { ...p.scenarios, [entry]: { ...p.scenarios[entry], name: after } },
      scenarioRevisions: revisions,
    }));
    slug = await save(input, next, dryRun, locale);
  }
  return {
    file: input.file,
    dryRun,
    written: changed && !dryRun,
    process: slug,
    entry,
    before,
    after,
    revision,
    summary: changed ? T.scenarioRenamed(dryRun, entry, slug, after, input.file) : T.manageNoChange(),
    notes: [],
  };
}

/** Deletes a scenario of a process of `file` with its runs (see the header). Throws, writing nothing, on a refusal. */
export async function deleteLilaScenario(request: DeleteLilaScenarioRequest): Promise<DeleteLilaScenarioResult> {
  const locale = request.locale ?? 'en';
  const T = agentToolMessages(locale);
  const dryRun = request.dryRun === true;
  const input = await openLilaProcess(request.file, { process: request.process, locale });
  const entry = findLilaScenario(input, request.scenario, locale);
  const { scenarios } = input.process;
  // R-PLAN-6: a process another process runs in place takes its parameters from the caller's
  // scenarios, so it may keep none of its own.
  const inPlace = processesOf(input.document)
    .filter((p) => p.slug !== input.process.slug)
    .flatMap((p) => callersOf(p.model.xml, processIds(input.process.model.xml), true).map((caller) => `${p.slug}/${caller}`));
  if (Object.keys(scenarios).length < 2 && inPlace.length === 0) throw new Error(T.manageLastScenario(entry, input.process.slug));
  const children = childrenOf(scenarios, entry);
  if (children.length > 0) throw new Error(T.manageScenarioExtended(entry, children.join(', ')));
  const removedRuns = input.process.runs.filter((run) => run.scenarioName === entry).map((run) => run.id);
  const next = withProcess(input, (p) => {
    const { [entry]: _scenario, ...kept } = p.scenarios;
    const { [entry]: _revision, ...revisions } = p.scenarioRevisions;
    return { ...p, scenarios: kept, scenarioRevisions: revisions, runs: p.runs.filter((run) => run.scenarioName !== entry) };
  });
  const slug = await save(input, next, dryRun, locale);
  return {
    file: input.file,
    dryRun,
    written: !dryRun,
    process: slug,
    entry,
    removedRuns,
    summary: T.scenarioDeleted(dryRun, entry, slug, input.file, removedRuns.length),
    notes: [
      ...(entry === BASE_SCENARIO ? [T.manageBaseScenarioNote(entry)] : []),
      ...(Object.keys(scenarios).length < 2 ? [T.manageCalledWithoutScenarioNote(input.process.slug, inPlace.join(', '))] : []),
    ],
  };
}
