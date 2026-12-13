/** @openwist/sdk: browser-safe entry point (no file access). For file helpers, workflows and the CLI building blocks use "@openwist/sdk/node". */

export const VERSION: string;
export const DEFAULT_BASE_URL: string;
export const CATALOG_URL: string;
export const DEFAULT_MODEL: string;
export const MAX_ITEMS: number;

export interface ClientOptions {
  /** Defaults to the OPENWIST_API_KEY environment variable where one exists. */
  apiKey?: string;
  /** Defaults to https://api.openwist.com/v1. Plain http is refused except for localhost unless allowInsecure is set. */
  baseUrl?: string;
  /** Seconds. Default 60. */
  timeout?: number;
  /** 0 to 10. Default 3. 429 and 503 are retried; 402 never is. */
  maxRetries?: number;
  headers?: Record<string, string>;
  allowInsecure?: boolean;
  catalogUrl?: string;
  /** Test hooks. */
  sleep?: (ms: number) => Promise<void>;
  rand?: () => number;
  fetch?: typeof fetch;
}
export interface RequestOptions { signal?: AbortSignal }

// ── errors ──────────────────────────────────────────────────────────
export interface ErrorDetails { status?: number | null; code?: string | null; type?: string | null; retryAfter?: number | null; method?: string | null; url?: string | null }
export class OpenwistError extends Error {
  constructor(message: string, details?: ErrorDetails);
  status: number | null; code: string | null; type: string | null; retryAfter: number | null; method: string | null; url: string | null;
}
export class APIConnectionError extends OpenwistError {}
export class APITimeoutError extends APIConnectionError {}
export class APIStatusError extends OpenwistError {}
export class BadRequestError extends APIStatusError {}
export class AuthenticationError extends APIStatusError {}
export class MissingApiKeyError extends AuthenticationError {}
export class InsufficientCreditError extends APIStatusError {}
export class PermissionDeniedError extends APIStatusError {}
export class NotFoundError extends APIStatusError {}
export class RequestTooLargeError extends APIStatusError {}
export class RateLimitError extends APIStatusError {}
export class ServerError extends APIStatusError {}
export class OverloadedError extends ServerError {}

// ── chat ────────────────────────────────────────────────────────────
export type Role = "system" | "user" | "assistant";
export interface TextPart { type: "text"; text: string }
export interface Message { role: Role; content: string | TextPart[] }
export interface ChatUsage { prompt_tokens: number; completion_tokens: number; total_tokens: number }
export interface ChatCompletion {
  id: string; object: "chat.completion"; model: string;
  choices: { index: number; message: { role: "assistant"; content: string | null }; finish_reason: string | null }[];
  usage?: ChatUsage;
}
export interface ChatChunk {
  id?: string; object?: string; model?: string;
  choices: { index: number; delta: { role?: string; content?: string }; finish_reason?: string | null }[];
  usage?: ChatUsage | null;
}
export interface CompletionParams {
  messages: Message[];
  /** exa-swift, exa-sage (default) or exa-apex; "swift", "sage", "apex" work too. */
  model?: string;
  max_tokens?: number; maxTokens?: number;
  stream_options?: { include_usage?: boolean }; streamOptions?: { include_usage?: boolean };
  extraBody?: Record<string, unknown>;
  timeout?: number; signal?: AbortSignal;
}
export interface Completions {
  create(params: CompletionParams & { stream: true }): Promise<AsyncGenerator<ChatChunk, void, void>>;
  create(params: CompletionParams & { stream?: false }): Promise<ChatCompletion>;
}
export interface AskOptions extends RequestOptions { system?: string; model?: string; web?: boolean; maxTokens?: number }
export interface AnswerOptions extends RequestOptions { system?: string; model?: string; maxResults?: number; maxTokens?: number }

export class Usage {
  requests: number; promptTokens: number; completionTokens: number; totalTokens: number;
  images: number; searches: number; speechChars: number; audioBytes: number;
  reset(): void;
  toDict(): Record<string, number>;
  toJSON(): Record<string, number>;
}

// ── models and datasets ─────────────────────────────────────────────
export interface HostedModel { id: string; object?: string; [k: string]: unknown }
export class OpenModel {
  slug: string; name: string; family?: string; kind: string; status?: string; tagline?: string; summary?: string;
  base?: string; params?: string; license?: string; repo?: string; gguf?: string; ggufQuant?: string; ollama?: string[];
  hfUrl?: string; ggufUrl?: string; url?: string; ctx?: string; size?: string;
  /** The catalogue's own keys, as in 0.1; each one also answers to its camelCase name above. */
  gguf_quant?: string; hf_url?: string; gguf_url?: string; page?: string; tools?: string[]; eval?: { metric: string; score: number; base: number } | null;
  ollamaRun(): string;
  /** Not available in JavaScript: throws an error that names the command to use instead. */
  download(...args: unknown[]): never;
}
export class OpenDataset {
  slug: string; name: string; status?: string; license?: string; tagline?: string; summary?: string; repo?: string; url?: string;
  total?: number; attribution?: string; attributionNotes?: string[]; download?: string; configs?: string[];
  subsets?: { id: string; name: string; total: number }[]; page?: string; attribution_notes?: string[];
  /** Not available in JavaScript: throws an error that names the Python SDK / Hugging Face command to use instead. */
  load(config?: string, ...args: unknown[]): never;
}
export interface HostedModelInfo { id: string; kind: "hosted"; name: string; inputPerMillion: number; outputPerMillion: number; bestFor: string; about: string }
export interface Models {
  list(): Promise<HostedModel[]>;
  /** The open-weight catalogue that ships with the SDK; call `ow.refreshCatalog()` first for the live one. */
  open(): OpenModel[];
  /** Throws RangeError for an unknown name. */
  get(name: string): OpenModel | HostedModelInfo;
}
export interface Datasets {
  list(): OpenDataset[];
  /** Throws RangeError for an unknown name. */
  get(name: string): OpenDataset;
  load(name: string, config?: string, o?: unknown): Promise<never>;
}

// ── media and search ────────────────────────────────────────────────
export type ImageStyle = "realistic" | "animated" | "illustration" | "logo" | "draft";
export type ImageSize = "1024x1024" | "1792x1024" | "1024x1792" | "1024x768" | "768x1024";
export type Aspect = "1:1" | "16:9" | "9:16" | "4:3" | "3:4";
export type Voice = "autumn" | "diana" | "hannah" | "austin" | "daniel" | "troy";
export class Image {
  b64Json: string; mimeType: string; prompt: string;
  readonly bytes: Uint8Array;
  blob(): Blob;
  /** Needs "@openwist/sdk/node". A folder path gets a unique file name. */
  save(path: string, o?: { existOk?: boolean }): Promise<string>;
}
export class ImageSet extends Array<Image> { save(directory?: string): Promise<string[]> }
export class Speech {
  audio: Uint8Array; mimeType: string; voice: string; readonly length: number;
  blob(): Blob;
  save(path: string): Promise<string>;
}
export class Transcription { text: string; toString(): string }
export interface Images { generate(prompt: string, o?: { n?: number; size?: ImageSize; aspect?: Aspect; style?: ImageStyle; signal?: AbortSignal }): Promise<ImageSet> }
export type AudioInput = Uint8Array | ArrayBuffer | Blob | string;
export interface AudioApi {
  readonly VOICES: readonly Voice[];
  /** A string is a file path and needs "@openwist/sdk/node". Up to 25 MB. */
  transcribe(file: AudioInput, o?: { language?: string; filename?: string; signal?: AbortSignal }): Promise<Transcription>;
  speech(text: string, o?: { voice?: Voice; lang?: string; signal?: AbortSignal }): Promise<Speech>;
}
export interface SearchHit { title: string; url: string; snippet: string }
export class SearchResults implements Iterable<SearchHit> {
  object: "search.results"; query: string; results: SearchHit[]; readonly length: number;
  [Symbol.iterator](): Iterator<SearchHit>;
  context(maxChars?: number): string;
}
export class Answer { text: string; sources: { title: string; url: string }[]; usage?: ChatUsage | null; toString(): string }
export function splitText(text: string, limit: number): string[];
export function joinAudio(parts: Uint8Array[], mime: string): Uint8Array;
/** Reads a WAV header. Throws OpenwistError if the bytes are not a WAV file with audio in it. */
export function wavInfo(bytes: Uint8Array): { channels: number; sampleRate: number; bitsPerSample: number; frames: number };

// ── conversation ────────────────────────────────────────────────────
export interface ConversationOptions { system?: string | null; model?: string | null; web?: boolean; maxChars?: number; maxMessages?: number }
export interface SayOptions extends RequestOptions { web?: boolean; maxTokens?: number }
export interface ConversationData { version: 1; system: string | null; model: string; web: boolean; messages: { role: "user" | "assistant"; content: string }[] }
export class Conversation {
  constructor(client: Openwist, o?: ConversationOptions);
  system: string | null; model: string; web: boolean;
  history: { role: "user" | "assistant"; content: string }[];
  trimmed: number; sources: { title: string; url: string }[];
  readonly messages: Message[];
  say(text: string, o?: SayOptions): Promise<string>;
  streamSay(text: string, o?: SayOptions): AsyncGenerator<string, void, void>;
  retry(o?: SayOptions): Promise<string>;
  undo(): string | null;
  reset(): void;
  fork(): Conversation;
  toDict(): ConversationData; toJSON(): ConversationData;
  loadDict(data: unknown): this;
  /** Need "@openwist/sdk/node". The saved file is private to you. */
  save(path: string): Promise<string>;
  load(path: string): Promise<this>;
}

// ── batch ───────────────────────────────────────────────────────────
export interface BatchRecord { index: number; input: unknown; key: string; ok: boolean; output: string | null; error: string | null; resumed?: boolean }
export interface BatchCheckpoint { load(): BatchRecord[] | Promise<BatchRecord[]>; append(record: BatchRecord): void | Promise<void> }
export interface BatchOptions extends RequestOptions {
  prompt?: string; system?: string; model?: string; maxTokens?: number; web?: boolean; concurrency?: number;
  /** A .jsonl path (needs "@openwist/sdk/node") or your own store. */
  checkpoint?: string | BatchCheckpoint; resume?: boolean;
  onError?: "record" | "raise";
  progress?: (done: number, total: number, record: BatchRecord) => void;
  func?: (item: any) => Promise<string> | string;
}
export class BatchResult {
  records: BatchRecord[]; stopped: string | null; readonly okCount: number; readonly errorCount: number;
  outputs(): (string | null)[]; errors(): BatchRecord[];
  toJsonl(): string; toCsv(o?: { safe?: boolean }): string;
  writeJsonl(path: string): Promise<string>; writeCsv(path: string, o?: { safe?: boolean }): Promise<string>;
}
export class Batch { run(items: Iterable<unknown>, o?: BatchOptions): Promise<BatchResult> }
export function render(template: string, values: unknown): string;

// ── recipes ─────────────────────────────────────────────────────────
export class Recipes {
  summarize(text: string, o?: { length?: "short" | "medium" | "long"; bullets?: boolean; language?: string; model?: string }): Promise<string>;
  translate(text: string, to: string, o?: { source?: string; model?: string }): Promise<string>;
  extract(text: string, fields: Record<string, string> | string[], o?: { retries?: number; model?: string }): Promise<Record<string, unknown>>;
  classify(text: string, labels: string[], o?: { model?: string; retries?: number }): Promise<string>;
  commitMessage(diff: string, o?: { model?: string }): Promise<string>;
  review(code: string, o?: { focus?: string; model?: string }): Promise<string>;
  changelog(commits: string, o?: { version?: string; model?: string }): Promise<string>;
  rewrite(text: string, o?: { tone?: string; model?: string }): Promise<string>;
  notes(audio: AudioInput, o?: { language?: string; model?: string }): Promise<{ transcript: string; notes: string }>;
}
export function jsonFrom(text: string): unknown;

// ── the client ──────────────────────────────────────────────────────
export class Openwist {
  constructor(options?: ClientOptions);
  chat: { completions: Completions };
  models: Models; datasets: Datasets; images: Images; audio: AudioApi;
  batch: Batch; recipes: Recipes; usage: Usage;
  readonly rateLimit: Record<string, string>;
  readonly baseUrl: string;
  readonly hasKey: boolean;
  /** Reads the live catalogue from the platform. Resolves to true when updated, false when offline (the built-in one stays). */
  refreshCatalog(): Promise<boolean>;
  /** One question, one answer as text. web: true grounds it in a web search. */
  ask(prompt: string, o?: AskOptions): Promise<string>;
  /** The answer as it is written, piece by piece. */
  stream(prompt: string, o?: AskOptions): AsyncGenerator<string, void, void>;
  /** Search the web, answer with the results as evidence, and return the sources. */
  answer(question: string, o?: AnswerOptions): Promise<Answer>;
  search(query: string, o?: { maxResults?: number; signal?: AbortSignal }): Promise<SearchResults>;
  conversation(o?: ConversationOptions): Conversation;
}

export function modelName(name?: string): string;
export function checkMessages(messages: unknown): Message[];
export default Openwist;
