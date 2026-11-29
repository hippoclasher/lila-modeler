/**
 * A `.lila` as the input of the CLI and the MCP server (#466): open one process of the archive,
 * find its scenarios by name, and write one scenario back. Everything goes through the engine's
 * own codec (`decodeLila`/`encodeLila` via `lilaFile.ts`); there is no second ZIP reader here.
 *
 * Paths. The CLI and MCP resolve a scenario's `model` and `extends` as paths relative to the
 * scenario file (`resolveExtends`). A process inside a `.lila` is given a **virtual folder** under
 * the archive's own path, mirroring the archive layout:
 *
 *   version 1:  /abs/pedido.lila/model.bpmn, /abs/pedido.lila/as-is.scenario.json
 *   version 2:  /abs/repo.lila/processes/<slug>/model.bpmn, …/<name>.scenario.json
 *
 * so `"model": "model.bpmn"` and `"extends": "as-is.scenario.json"` resolve exactly as they do in
 * the project folder and in the web app, and the CLI's model-mismatch check needs no special case.
 * Those paths never exist on disk; `lilaScenarioReader` serves them from memory.
 */
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

import { messages, type Locale } from '../messages/index.js';
import {
  decodeLila,
  processesOf,
  processIds,
  processSlug,
  ProjectFormatError,
  withProcesses,
  type ProcessDocument,
  type ProjectDocument,
  type ScenarioDocument,
} from '../project/index.js';
import { calledModels } from '../bpmn/expand-calls.js';
import { writeLilaFile } from './lilaFile.js';
import { ProjectIOError } from './projectIO.js';

const SCENARIO_SUFFIX = '.scenario.json';
const MODEL_FILE = 'model.bpmn';

/** One process of a `.lila`, opened for reading (and, through `writeLilaScenario`, writing). */
export interface LilaProcess {
  /** Absolute path of the `.lila`, with `/` separators. */
  readonly file: string;
  /** The whole decoded project: every process, so a write can carry the others unchanged. */
  readonly document: ProjectDocument;
  /** The selected process. */
  readonly process: ProcessDocument;
  /** Every slug of the project, in tab order. */
  readonly slugs: readonly string[];
  /** Virtual folder of the process, ending in `/` (see the header). */
  readonly root: string;
  /** Virtual path of the process's `model.bpmn`: `${root}model.bpmn`. */
  readonly modelPath: string;
  /**
   * The file as it was on disk when it was opened, taken **before** reading it: a write is refused
   * unless the file is still exactly this (`writeLilaProject`). Its own copy, not the shared map
   * of `projectIO.ts`, so two writers in one process cannot vouch for each other.
   */
  readonly snapshot: LilaSnapshot;
}

/** Identity of a file on disk for the "did it change?" check. */
export interface LilaSnapshot {
  readonly mtimeMs: number;
  readonly size: number;
  /** Changes with every `rename` over the file, which is how every `.lila` write lands. */
  readonly ino: number;
}

async function snapshotOf(path: string): Promise<LilaSnapshot | null> {
  try {
    const info = await stat(path);
    return { mtimeMs: info.mtimeMs, size: info.size, ino: info.ino };
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return null;
    throw error;
  }
}

function sameSnapshot(a: LilaSnapshot | null, b: LilaSnapshot): boolean {
  return a !== null && a.mtimeMs === b.mtimeMs && a.size === b.size && a.ino === b.ino;
}

/** `/`-separated absolute path, the same rule as `absolutePath` in `cli-shared.ts`. */
function absolute(file: string): string {
  return resolve(file).replaceAll('\\', '/');
}

/**
 * `true` when the archive has the version 2 layout. A version 2 manifest that lists a single
 * process decodes with `process` and no `processes` (#517); a version 1 archive never has `process`.
 */
function isVersion2(document: ProjectDocument): boolean {
  return document.process !== undefined || (document.processes !== undefined && document.processes.length > 0);
}

/**
 * Where `input`'s process is once `written` is on disk (#613): its slug and its virtual folder. A
 * project with a single process is written as version 1 (`encodeLila`, #517), whose process is
 * named after the project and lives at the archive's root, so a version 2 archive with a single
 * process gets a new slug on its first write; what a write reports has to name the process as it is
 * now. With several processes nothing moves.
 */
export function lilaWritten(input: LilaProcess, written: ProjectDocument): { readonly slug: string; readonly root: string } {
  if ((written.processes?.length ?? 0) > 0) return { slug: input.process.slug, root: `${input.file}/processes/${input.process.slug}/` };
  return { slug: processSlug(written.name), root: `${input.file}/` };
}

/** `file` read and decoded, with the snapshot taken before the bytes (see `openLilaProcess`). */
async function readLila(
  file: string,
  locale: Locale,
): Promise<{ path: string; document: ProjectDocument; snapshot: LilaSnapshot }> {
  const path = absolute(file);
  // Snapshot first, bytes second: if the file changes in between, the snapshot is the older one
  // and the write is refused, rather than the newer snapshot vouching for older bytes.
  const snapshot = await snapshotOf(path);
  if (snapshot === null) throw new Error(messages(locale).mcp.fileMissing(path));
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(path));
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') throw new Error(messages(locale).mcp.fileMissing(path));
    throw error;
  }
  try {
    return { path, document: decodeLila(bytes), snapshot };
  } catch (error) {
    if (error instanceof ProjectFormatError) throw new Error(messages(locale).cli.lilaUnreadable(path, `${error.code}: ${error.message}`));
    throw error;
  }
}

function lilaProcessOf(
  read: { path: string; document: ProjectDocument; snapshot: LilaSnapshot },
  process: ProcessDocument,
  slugs: readonly string[],
): LilaProcess {
  const { path, document, snapshot } = read;
  const root = isVersion2(document) ? `${path}/processes/${process.slug}/` : `${path}/`;
  return { file: path, document, process, slugs, root, modelPath: `${root}${MODEL_FILE}`, snapshot };
}

/**
 * Opens `file` and selects one process: `process` (a slug) when given, the only one when there is
 * one, and an error listing the slugs when there are several and none was named. Records the
 * file's mtime/size snapshot, so a later `writeLilaScenario` refuses to overwrite a file somebody
 * else changed in between (`E-CAMBIO-EXTERNO`, same bookkeeping as the desktop).
 */
export async function openLilaProcess(
  file: string,
  options: { process?: string | undefined; locale?: Locale | undefined } = {},
): Promise<LilaProcess> {
  const C = messages(options.locale ?? 'en').cli;
  const read = await readLila(file, options.locale ?? 'en');
  const all = processesOf(read.document);
  const slugs = all.map((p) => p.slug);
  let selected: ProcessDocument | undefined;
  if (options.process !== undefined) {
    selected = all.find((p) => p.slug === options.process);
    if (selected === undefined) throw new Error(C.lilaUnknownProcess(read.path, options.process, slugs.join(', ')));
  } else if (all.length === 1) {
    selected = all[0];
  } else {
    throw new Error(C.lilaProcessRequired(read.path, slugs.join(', ')));
  }
  return lilaProcessOf(read, selected as ProcessDocument, slugs);
}

/**
 * Every process of `file`, opened as `openLilaProcess` opens one, from a single read (#628): the
 * inventory of a project. `formatVersion` is the layout on disk: 2 for a repository
 * (`processes/<slug>/`), 1 otherwise.
 */
export async function openLilaProject(
  file: string,
  options: { locale?: Locale | undefined } = {},
): Promise<{ readonly file: string; readonly document: ProjectDocument; readonly formatVersion: 1 | 2; readonly processes: readonly LilaProcess[] }> {
  const read = await readLila(file, options.locale ?? 'en');
  const all = processesOf(read.document);
  const slugs = all.map((p) => p.slug);
  return {
    file: read.path,
    document: read.document,
    formatVersion: isVersion2(read.document) ? 2 : 1,
    processes: all.map((p) => lilaProcessOf(read, p, slugs)),
  };
}

/**
 * The entry name (`<name>.scenario.json`) of the scenario `name` in `input`'s process. Accepted,
 * in this order: the entry name itself, the entry name without `.scenario.json`, and the
 * scenario's own `"name"` field (which must then be unique in the process).
 */
export function findLilaScenario(
  input: LilaProcess,
  name: string,
  locale: Locale = 'en',
  options: { fileTried?: boolean } = {},
): string {
  const C = messages(locale).cli;
  const scenarios = input.process.scenarios;
  if (Object.hasOwn(scenarios, name)) return name;
  if (Object.hasOwn(scenarios, `${name}${SCENARIO_SUFFIX}`)) return `${name}${SCENARIO_SUFFIX}`;
  const byName = Object.keys(scenarios)
    .sort()
    .filter((entry) => scenarios[entry]?.['name'] === name);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) throw new Error(C.lilaScenarioAmbiguous(name, byName.join(', ')));
  const available = Object.keys(scenarios).sort().join(', ');
  // `fileTried`: the caller (a CLI argument) looked for a file of that name first, so say so.
  throw new Error(
    options.fileTried === true
      ? C.lilaScenarioNotFound(name, input.process.slug, input.file, available)
      : C.lilaScenarioUnknown(name, input.process.slug, input.file, available),
  );
}

/** Virtual path of the scenario `entry` of `input` (see the header). */
export function lilaScenarioPath(input: LilaProcess, entry: string): string {
  return `${input.root}${entry}`;
}

/**
 * A `ScenarioReader` for `resolveExtends`/`loadResolvedScenario`: a path inside the `.lila`
 * (anything under `<file>/`) is served from the process's scenarios in memory, and an unknown one
 * is an error — never a read of a disk path that happens to look like it. Any other path goes to
 * `fallback` (the disk reader), so an inline scenario may still `extends` a real file.
 */
export function lilaScenarioReader(
  input: LilaProcess,
  fallback: (path: string) => unknown,
  locale: Locale = 'en',
): (path: string) => unknown {
  return (path) => {
    if (!path.startsWith(`${input.file}/`)) return fallback(path);
    const entry = path.startsWith(input.root) ? path.slice(input.root.length) : '';
    const scenario = entry === '' || entry.includes('/') ? undefined : input.process.scenarios[entry];
    if (scenario === undefined || !Object.hasOwn(input.process.scenarios, entry)) {
      throw new Error(
        messages(locale).cli.lilaScenarioUnknown(
          path.slice(input.file.length + 1),
          input.process.slug,
          input.file,
          Object.keys(input.process.scenarios).sort().join(', '),
        ),
      );
    }
    return scenario;
  };
}

/** `name` as a flat scenario entry name: `.scenario.json` appended when missing, no folders. */
export function lilaScenarioEntryName(name: string, locale: Locale = 'en'): string {
  const entry = name.endsWith(SCENARIO_SUFFIX) ? name : `${name}${SCENARIO_SUFFIX}`;
  if (
    entry.length <= SCENARIO_SUFFIX.length ||
    entry.includes('/') ||
    entry.includes('\\') ||
    entry.startsWith('.')
  ) {
    throw new Error(messages(locale).cli.lilaScenarioEntryName(name));
  }
  return entry;
}

/** One write at a time per file in this process: check-then-write must not interleave. */
const writing = new Map<string, Promise<unknown>>();

async function exclusive<T>(file: string, work: () => Promise<T>): Promise<T> {
  const run = (writing.get(file) ?? Promise.resolve()).catch(() => {}).then(work);
  const tail = run.catch(() => {});
  writing.set(file, tail);
  try {
    return await run;
  } finally {
    if (writing.get(file) === tail) writing.delete(file);
  }
}

/**
 * Saves `document` over `input.file`: the shared write of every tool that edits an opened `.lila`
 * (`patch_scenario`, and the process tools built on it). Atomic (`writeLilaFile`: a temporary file
 * and a `rename`, so an error never leaves a partial archive), and refused, writing nothing, unless
 * the file on disk is still the one `openLilaProcess` read (`input.snapshot`). The comparison runs
 * inside `writeLilaFile`'s cross-process lock (`${file}.lock`), so a writer in another process (a
 * second MCP server, the CLI, the desktop) cannot pass the same check before either renames. Writes to the same
 * file are serialized within the process, so of two concurrent callers that opened the same
 * version, the second one is refused (`lilaChangedOnDisk`) instead of silently overwriting the
 * first. Returns `document`.
 */
/**
 * An `Error` with the message in the caller's language and a stable `code` (#538), so a caller can
 * tell «changed on disk» (`E-CAMBIO-EXTERNO`) and «busy» (`E-ARCHIVO-OCUPADO`) apart without
 * reading the text.
 */
function codedError(message: string, code: 'E-CAMBIO-EXTERNO' | 'E-ARCHIVO-OCUPADO'): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

export async function writeLilaProject(
  input: LilaProcess,
  document: ProjectDocument,
  locale: Locale = 'en',
): Promise<ProjectDocument> {
  const { problems: _problems, loose: _loose, ...clean } = document;
  return exclusive(input.file, async () => {
    try {
      // `overwrite`: the check in `beforeWrite`, against this caller's own snapshot and inside the
      // cross-process lock, replaces the shared map of `projectIO.ts`.
      await writeLilaFile(input.file, clean, {
        overwrite: true,
        beforeWrite: async () => {
          if (!sameSnapshot(await snapshotOf(input.file), input.snapshot)) {
            throw codedError(messages(locale).cli.lilaChangedOnDisk(input.file), 'E-CAMBIO-EXTERNO');
          }
        },
      });
    } catch (error) {
      if (error instanceof ProjectIOError && error.code === 'E-ARCHIVO-OCUPADO') {
        throw codedError(messages(locale).cli.lilaBusy(input.file), 'E-ARCHIVO-OCUPADO');
      }
      if (error instanceof ProjectIOError && error.code === 'E-CAMBIO-EXTERNO') {
        throw codedError(messages(locale).cli.lilaChangedOnDisk(input.file), 'E-CAMBIO-EXTERNO');
      }
      if (error instanceof ProjectIOError) throw new Error(`${input.file}: ${error.code}: ${error.message}`);
      throw error;
    }
    return clean;
  });
}

/**
 * Writes `scenario` as the entry `entry` of `input`'s process and saves the `.lila` through
 * `writeLilaProject` (atomic, refused if the file changed since it was opened).
 * The scenario's revision goes up by one, so the app sees the runs of the old version as stale.
 * Every other process, scenario and run is carried through unchanged; the archive is re-encoded
 * canonically (`encodeLila`), so an archive the app or the engine wrote keeps every other entry
 * byte for byte. Entries it could not read are kept as they are, as in any save of a `.lila` (#725).
 * Returns the project as written.
 */
export async function writeLilaScenario(
  input: LilaProcess,
  entry: string,
  scenario: ScenarioDocument,
  locale: Locale = 'en',
): Promise<ProjectDocument> {
  const name = lilaScenarioEntryName(entry, locale);
  const processes = processesOf(input.document).map((p): ProcessDocument => {
    if (p.slug !== input.process.slug) return p;
    return {
      ...p,
      scenarios: { ...p.scenarios, [name]: scenario },
      scenarioRevisions: { ...p.scenarioRevisions, [name]: (p.scenarioRevisions[name] ?? 0) + 1 },
    };
  });
  return writeLilaProject(input, withProcesses(input.document, processes), locale);
}

/**
 * R-PLAN-6: the models a call activity of `lila`'s process may run in place, by BPMN process id:
 * every other process of the project. `undefined` without a `.lila` (a call activity of a bare
 * `.bpmn` stays a task, R-PLAN-4).
 */
export function calledModelsOf(lila: Pick<LilaProcess, 'document' | 'process'> | undefined): Map<string, string> | undefined {
  if (lila === undefined) return undefined;
  const others = processesOf(lila.document).filter((p) => p.slug !== lila.process.slug).map((p) => p.model.xml);
  return calledModels(others, processIds);
}
