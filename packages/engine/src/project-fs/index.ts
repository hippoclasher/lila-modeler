/**
 * `@lila-modeler/engine/project-fs`: the project on disk (#466), Node only. The folder reader and
 * writer (ADR-018, ADR-029), the `.lila` file (ADR-027) and the `.lila`-as-input helpers of the CLI
 * and MCP server. It moved here from `apps/desktop` so the desktop, the CLI and the MCP server
 * share one implementation.
 *
 * `@lila-modeler/engine/project` stays the browser-safe half (the document contract and the
 * in-memory codec, which the web app bundles); nothing in this subpath may be imported from there.
 */
export {
  assertNotAnotherProject,
  assertPathsUnchanged,
  hasProjectModel,
  isOwnSnapshot,
  isRecordableProject,
  occupiedSlugs,
  ProjectIOError,
  readProjectFolder,
  rememberSnapshot,
  writeProjectFolder,
} from './projectIO.js';
export type { WriteProjectFsImpl, WriteProjectOptions } from './projectIO.js';
export { readLilaFile, withLilaLock, writeLilaFile } from './lilaFile.js';
export type { WriteLilaOptions } from './lilaFile.js';
export { isLilaPath, isMiscasedModelFile, isSymlink } from './paths.js';
export {
  calledModelsOf,
  findLilaScenario,
  lilaScenarioEntryName,
  lilaScenarioPath,
  lilaScenarioReader,
  lilaWritten,
  openLilaProcess,
  writeLilaProject,
  writeLilaScenario,
} from './input.js';
export type { LilaProcess, LilaSnapshot } from './input.js';
export {
  DIAGRAM_OVERLAYS,
  exportDiagram,
  exportDocument,
  exportResults,
  writeExportDirectory,
  writeExportFile,
} from './exports.js';
export type { DiagramOverlay, DocumentExport, ExportedRun, ExportSource, ResultsExport, RunSelection, WriteExportOptions } from './exports.js';
export { saveLilaRun, saveSimulationRun } from './save-run.js';
export type { SavedRun } from './save-run.js';
export { BASE_SCENARIO, createLilaProcess, readLilaOutline } from './outline.js';
export type { CreatedLilaProcess, CreateLilaProcessOptions, LilaOutline } from './outline.js';
export {
  annotateLilaElement,
  createLilaProject,
  importLilaScenarioSheet,
  readBpmnArgument,
  lilaRaciMatrix,
  lilaScenarioTemplate,
  raciCsv,
} from './agent-tools.js';
export type {
  AnnotateRequest,
  AnnotateResult,
  CreatedScenario,
  CreateProjectRequest,
  CreateProjectResult,
  LilaRaciMatrix,
  LilaTarget,
  SheetImportChange,
  SheetImportRequest,
  SheetImportResult,
} from './agent-tools.js';
export { attributeDefinitionsOf, defineLilaAttribute, lilaAttributeList } from './attributes.js';
export type { DefineAttributeRequest, DefineAttributeResult, LilaAttributeList, RemovedAttributeValue } from './attributes.js';
export { editLilaProcess } from './edit.js';
export { lilaProjectInventory, lilaScenarioView } from './inventory.js';
export type { LilaProcessSummary, LilaProjectInventory, LilaRunSummary, LilaScenarioSummary, LilaScenarioView } from './inventory.js';
export type { EditedLilaProcess, EditLilaProcessOptions } from './edit.js';
export { putLilaProcessBpmn, readLilaProcessBpmn } from './process-bpmn.js';
export {
  patchLilaScenario,
  sameScenario,
  validatePatchedScenario,
  withoutPhantomFile,
  withRelativeModel,
} from './patch-scenario.js';
export type { PatchLilaScenarioRequest, PatchLilaScenarioResult } from './patch-scenario.js';
// The JSON Patch of `patch_scenario` (#635: moved from `packages/mcp` so the CLI shares it).
export { applyJsonPatch, buildPatchDelta } from '../json-patch.js';
export type { JsonPatchOp } from '../json-patch.js';
export type { LilaProcessBpmn, PutLilaProcessBpmnRequest, PutLilaProcessBpmnResult } from './process-bpmn.js';
export { deleteLilaProcess, deleteLilaScenario, renameLilaProcess, renameLilaScenario } from './manage.js';
export type {
  DeleteLilaProcessRequest,
  DeleteLilaProcessResult,
  DeleteLilaScenarioRequest,
  DeleteLilaScenarioResult,
  RenameLilaProcessRequest,
  RenameLilaProcessResult,
  RenameLilaScenarioRequest,
  RenameLilaScenarioResult,
} from './manage.js';
