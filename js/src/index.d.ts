export const VERSION: string;
export const DEFAULT_BASE_URL: string;
export const DEFAULT_MODEL: string;

export interface OpenwistOptions {
  /** Defaults to the OPENWIST_API_KEY environment variable. Keep it on your server. */
  apiKey?: string;
  /** Defaults to https://api.openwist.com/v1. Must be https (http only for localhost). */
  baseUrl?: string;
  /** Milliseconds per request. Default 60000. */
  timeout?: number;
  /** Retries for 429, 503 and connection failures. Default 3. */
  maxRetries?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}
export interface ChatMessage { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null; [k: string]: unknown }
export interface ChatParams { model?: string; messages: ChatMessage[]; max_tokens?: number; temperature?: number; top_p?: number; stop?: string | string[]; [k: string]: unknown }
export interface ChatCompletion {
  id: string;
  choices: { index: number; message: ChatMessage; finish_reason: string | null }[];
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  [k: string]: unknown;
}
export interface ChatChunk { id?: string; choices: { index: number; delta: { role?: string; content?: string }; finish_reason?: string | null }[]; [k: string]: unknown }
export interface HostedModel { id: string; [k: string]: unknown }
export interface OpenModel {
  slug: string; name: string; family: string; tagline: string; summary: string; base: string; params: string; license: string;
  repo: string; gguf: string; gguf_quant: string; hf_url: string; gguf_url: string; ollama: string[]; tools: string[];
  eval: { metric: string; score: number; base: number } | null; page: string;
  ollamaRun(): string;
}
export interface Dataset {
  slug: string; name: string; tagline: string; license: string; repo: string; url: string; total: number; configs: string[];
  subsets: { id: string; name: string; total: number }[]; attribution: string; download: string; page: string;
}

export class OpenwistError extends Error { status?: number; code?: string; requestId?: string; body?: unknown }
export class APIConnectionError extends OpenwistError {}
export class APITimeoutError extends APIConnectionError {}
export class APIStatusError extends OpenwistError {}
export class BadRequestError extends APIStatusError {}
export class AuthenticationError extends APIStatusError {}
export class InsufficientCreditError extends APIStatusError {}
export class PermissionDeniedError extends APIStatusError {}
export class NotFoundError extends APIStatusError {}
export class RateLimitError extends APIStatusError { retryAfter?: number }
export class ServerError extends APIStatusError { retryAfter?: number }

export class Openwist {
  constructor(options?: OpenwistOptions);
  readonly baseUrl: string;
  chat: { completions: {
    create(p: ChatParams & { stream?: false }): Promise<ChatCompletion>;
    create(p: ChatParams & { stream: true }): Promise<AsyncIterable<ChatChunk>>;
  } };
  models: { list(): Promise<HostedModel[]>; open(): OpenModel[]; get(name: string): OpenModel };
  datasets: { list(): Dataset[]; get(name: string): Dataset };
  ask(prompt: string, o?: { system?: string; model?: string; [k: string]: unknown }): Promise<string>;
  stream(prompt: string, o?: { system?: string; model?: string; [k: string]: unknown }): AsyncGenerator<string>;
}
export default Openwist;
