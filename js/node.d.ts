/** @openwist/sdk/node: everything in the main entry point plus file helpers, workflows and the CLI building blocks. */
import { Openwist as Core, ClientOptions } from "./index.js";
export * from "./index.js";

export class Openwist extends Core {
  constructor(options?: ClientOptions);
  workflows: Workflows;
}

export function loadItems(file: string, o?: { column?: string }): unknown[];
export function readTextFile(path: string, limit?: number): string;
export function parseCsv(text: string): string[][];

export class WorkflowError extends Error { status: number | null; code: string | null }
export type StepKind = "ask" | "search" | "image" | "speech" | "transcribe" | "read" | "write" | "extract" | "summarize" | "translate" | "classify" | "set" | "map";
export interface WorkflowStep { use: StepKind; id?: string; [field: string]: unknown }
export interface WorkflowSpec { name?: string; inputs?: Record<string, { required?: boolean; default?: unknown }>; steps: WorkflowStep[] }
export interface WorkflowOptions { workdir?: string; allowOutside?: boolean; overwrite?: boolean; log?: (line: string) => void }
export class Workflow {
  constructor(client: Core, spec: WorkflowSpec, o?: WorkflowOptions);
  readonly name: string;
  validate(): string[];
  run(inputs?: Record<string, unknown>, o?: { dryRun?: boolean }): Promise<Record<string, any>>;
}
export class Workflows {
  /** A path to a .json file, or an object. */
  load(source: string | WorkflowSpec, o?: WorkflowOptions): Workflow;
  run(source: string | WorkflowSpec, inputs?: Record<string, unknown>, o?: WorkflowOptions & { dryRun?: boolean }): Promise<Record<string, any>>;
}
export function fill(value: unknown, scope: Record<string, unknown>): unknown;
export const STEP_FIELDS: Record<StepKind, readonly string[]>;
