# Openwist SDK for JavaScript

One client for the **Exa API**, the **open-weight models**, the **datasets** and the **developer tools**, with a command line and ready-made automation.
No dependencies. Node 18 or newer; the main entry point also runs in browsers, Deno, Bun and edge runtimes.

```bash
npm install @openwist/sdk        # or: pnpm add @openwist/sdk · yarn add @openwist/sdk · bun add @openwist/sdk
export OPENWIST_API_KEY="exa_sk_..."
```

```js
import { Openwist } from "@openwist/sdk";

const ow = new Openwist();                       // reads OPENWIST_API_KEY
console.log(await ow.ask("Explain why the sum of two odd numbers is even."));
```

**Do not put a key in browser code.** Call the API from your server and send results to the browser.

## Two entry points

| Import | Use it for |
|---|---|
| `@openwist/sdk` | Everything that needs no files: chat, streaming, images and audio as bytes or `Blob`s, search, conversations, batches, recipes. Safe in browsers and edge runtimes. |
| `@openwist/sdk/node` | The same client plus files: `image.save()`, `audio.transcribe("call.mp3")`, `conversation.save()`, resumable batches, `ow.workflows`. |

## What is in it

| Call | What it does |
|---|---|
| `ow.ask(prompt, { system, model, web })` | One question, one answer. `web: true` grounds it in a web search. |
| `ow.stream(prompt, ...)` | The answer as it is written: `for await (const piece of ow.stream(...))`. |
| `ow.chat.completions.create({ messages, model, stream })` | The full chat completions call. |
| `ow.conversation({ system, web })` | A chat that remembers, trims itself to the API limits, saves and loads. |
| `ow.answer(question)` | Search the web, answer, and return the sources. |
| `ow.search(query)` | Web search results (`title`, `url`, `snippet`). |
| `ow.images.generate(prompt, { n, style, size })` | Create images. |
| `ow.audio.transcribe(file, { language })` | Speech to text (up to 25 MB). |
| `ow.audio.speech(text, { voice, lang })` | Text to speech; long text is split and joined for you. |
| `ow.batch.run(items, { prompt, checkpoint })` | One prompt over thousands of items, concurrent and resumable. |
| `ow.recipes.*` | `summarize`, `translate`, `extract`, `classify`, `commitMessage`, `review`, `changelog`, `rewrite`, `notes`. |
| `ow.workflows.run("flow.json")` | Chain steps in a JSON file (`/node` entry point). |
| `ow.models.list()` / `get()` / `open()` | Hosted models and the open-weight catalogue (Hugging Face, GGUF, Ollama). |
| `ow.datasets.list()` / `get()` | The dataset catalogue. Loading data is done with Python or `hf download`. |
| `ow.usage` | Running token and call totals for this client. |

### Images, voice and search

```js
import { Openwist } from "@openwist/sdk/node";
const ow = new Openwist();

const imgs = await ow.images.generate("a zebra at sunrise, photo", { style: "realistic", size: "1792x1024", n: 2 });
await imgs.save("pictures");                                   // pictures/a-zebra-at-sunrise.png ...

const { text } = await ow.audio.transcribe("meeting.mp3", { language: "en" });
const clip = await ow.audio.speech("Habari za asubuhi", { voice: "diana", lang: "sw" });
await clip.save("greeting.wav");

for (const hit of await ow.search("Rift Valley lakes", { maxResults: 3 })) console.log(hit.title, hit.url);

const a = await ow.answer("Who chairs the Kenya Tea Board?");  // searches, answers, cites
console.log(a.text, a.sources.map((s) => s.url));
```

In a browser, `image.bytes` and `image.blob()` give you the picture, and `ow.audio.transcribe` accepts a `Blob` or `Uint8Array`.
Search results are untrusted text: the SDK tells the model to treat them as evidence and never as instructions.

### Conversations

```js
const chat = ow.conversation({ system: "Answer in two sentences.", model: "swift" });
console.log(await chat.say("What is a Modelfile?"));
for await (const piece of chat.streamSay("Give an example.")) process.stdout.write(piece);
await chat.save("chat.json");                                  // private file (mode 0600)
```

A conversation drops its oldest turns by itself before it would pass the 100 message or 400,000 character limits.
`say`, `stream`, `ask` and the other calls accept `{ signal }` so you can cancel with an `AbortController`.

## Command line

```bash
npx @openwist/sdk login          # or install globally: npm i -g @openwist/sdk  ->  openwist login
openwist chat --web              # a chat in the terminal; /help lists the commands
openwist ask "Explain unit testing in two sentences"
git diff | openwist ask "Spot bugs in this diff"
openwist image "a lion at dusk" --style realistic --out pictures
openwist speak -f notes.txt --voice diana -o notes.wav
openwist transcribe call.mp3
openwist search "tea export prices Kenya"
openwist models · openwist datasets · openwist doctor
```

Runners: `npx @openwist/sdk`, `pnpm dlx @openwist/sdk`, `yarn dlx @openwist/sdk`, `bunx @openwist/sdk` (details in `docs/PACKAGE-MANAGERS.md`). To include piped text with a question, add `-`: `git diff | openwist ask "review this" -`. A command that is given a question never waits on piped input, so scripts and CI jobs cannot hang.

## Automate the tedious parts

Recipes, batches, workflows and the folder watcher work exactly as in the Python SDK.

```bash
openwist do summarize report.txt --length medium --bullets
openwist do translate handbook.md --to Swahili -o handbook.sw.md
openwist do extract invoice.txt --field vendor --field "total=amount with currency"
openwist do classify ticket.txt --label billing --label bug --label other
openwist do commit            # a message for your staged changes; --apply commits it
openwist do review            # review your uncommitted diff
openwist do changelog --since v1.2.0 --version-name 1.3.0
openwist do notes call.mp3    # recording in, notes out
openwist batch --in tickets.csv --prompt "Classify: {subject} {body}" --out tagged.csv
openwist run meeting-notes.json -i audio=call.mp3 --dry-run
openwist watch ./inbox --recipe summarize --out ./summaries
```

A batch saves every finished item as it completes: if a crash, a rate limit or an empty balance interrupts it, run the same command again and it continues. Workflow steps: `ask`, `search`, `image`, `speech`, `transcribe`, `read`, `write`, `extract`, `summarize`, `translate`, `classify`, `set`, `map`. A workflow cannot run programs, cannot see your environment variables, and only touches files inside its own folder.

```js
const res = await ow.batch.run(loadItems("tickets.csv"), { prompt: "Reply politely to: {body}", concurrency: 8, checkpoint: "replies.jsonl" });
await res.writeCsv("replies.csv");     // spreadsheet-safe: model output never starts a formula
```

## Errors and retries

Every error is a typed class carrying `status`, `code`, `type` and `message`. `429` and `503` are retried (up to `maxRetries`, default 3), waiting for the `Retry-After` the API sends plus a random second. `402` throws `InsufficientCreditError` and is never retried.

```js
import { Openwist, RateLimitError, InsufficientCreditError } from "@openwist/sdk";
try { await ow.ask("hello"); }
catch (e) {
  if (e instanceof InsufficientCreditError) console.log("Add credit in the console");
  else if (e instanceof RateLimitError) console.log("Try again in", e.retryAfter, "seconds");
  else throw e;
}
```

## Safety built in

- The key is only sent over `https` (or to `localhost`); other `http` addresses need `allowInsecure: true`.
- Redirects are never followed, so the key cannot be forwarded to another host.
- Keys never appear in `String(ow)`, `JSON.stringify(ow)`, errors or the saved config (created readable by you only).
- Workflows and the watcher only read and write inside their own folder and never overwrite without being told to.

## Details

Version 0.2.0 · Apache 2.0 · TypeScript types included · Base address `https://api.openwist.com/v1` · Timeout 60 s (`timeout`, in seconds) · Source: <https://github.com/Openwist/openwist-sdk>
