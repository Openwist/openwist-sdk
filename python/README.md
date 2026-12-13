# Openwist SDK for Python

One client for the **Exa API**, the **open-weight models**, the **datasets** and the **developer tools**,
with a command line and ready-made automation. No required dependencies. Python 3.9 or newer.

```bash
pip install openwist
pip install "openwist[all]"      # hub, data and tools extras
export OPENWIST_API_KEY="exa_sk_..."
```

```python
from openwist import Openwist

ow = Openwist()                                  # reads OPENWIST_API_KEY
print(ow.ask("Explain why the sum of two odd numbers is even."))
```

Never put a key in browser code or commit it. Call the API from your server.

## What is in it

| Call | What it does |
|---|---|
| `ow.ask(prompt, system=None, model="exa-sage", web=False)` | One question, one answer. `web=True` grounds it in a web search. |
| `ow.stream(prompt, ...)` | The answer as it is written. |
| `ow.chat.completions.create(...)` | The full chat completions call (`stream=True` for chunks). |
| `ow.conversation(system=..., web=...)` | A chat that remembers, trims itself to the API limits, saves and loads. |
| `ow.answer(question)` | Search the web, answer, and return the sources. |
| `ow.search(query)` | Web search results (title, url, snippet). |
| `ow.images.generate(prompt, n=1, style=..., size=...)` | Create images; `.save(folder)`. |
| `ow.audio.transcribe(file, language=None)` | Speech to text. |
| `ow.audio.speech(text, voice="autumn", lang="en")` | Text to speech; long text is split and joined for you. |
| `ow.batch.run(items, prompt="{input}", checkpoint="run.jsonl")` | One prompt over thousands of items, concurrent and resumable. |
| `ow.recipes.*` | `summarize`, `translate`, `extract`, `classify`, `commit_message`, `review`, `changelog`, `rewrite`, `notes`. |
| `ow.workflows.run("flow.json")` | Chain steps in a JSON file. |
| `ow.models.list()` / `get()` / `open()` | Hosted models, and the open-weight catalogue (Hugging Face, GGUF, Ollama). |
| `ow.datasets.list()` / `get()` / `load()` | The dataset catalogue and loading through Hugging Face `datasets`. |
| `ow.tools.lint()` / `scribe()` / `nia` | Modelfile Lint, owistscribe and Nia. |
| `ow.usage` | Running token and call totals for this client. |

### Images, voice and search

```python
imgs = ow.images.generate("a zebra at sunrise, photo", style="realistic", size="1792x1024", n=2)
imgs.save("pictures")                                    # pictures/a-zebra-at-sunrise.png ...

text = ow.audio.transcribe("meeting.mp3", language="en").text      # up to 25 MB per file
ow.audio.speech("Habari za asubuhi", voice="diana", lang="sw").save("greeting.wav")

for hit in ow.search("Rift Valley lakes", max_results=3):
    print(hit.title, hit.url)

a = ow.answer("Who chairs the Kenya Tea Board?")         # searches, answers, cites
print(a.text, [s["url"] for s in a.sources])
```

Search results are untrusted text. The SDK tells the model to treat them as evidence and never as instructions.

### Conversations

```python
chat = ow.conversation(system="Answer in two sentences.", model="swift")
print(chat.say("What is a Modelfile?"))
for piece in chat.stream_say("Give an example."):
    print(piece, end="")
chat.save("chat.json")                                   # private file (mode 0600)
```

A conversation drops its oldest turns by itself before it would pass the 100 message or 400,000 character limits.

## Command line

```bash
openwist login                          # saves your key for the CLI (readable by you only)
openwist chat --web                     # a chat in the terminal; /help lists the commands
openwist ask "Explain unit testing in two sentences"
git diff | openwist ask "Spot bugs in this diff"
openwist image "a lion at dusk" --style realistic --out pictures
openwist speak -f notes.txt --voice diana -o notes.wav
openwist transcribe call.mp3
openwist search "tea export prices Kenya"
openwist models
openwist datasets
openwist doctor                         # checks your key and connection
```

Exit codes: `0` success, `1` error, `2` usage, `3` finished with some failures.

## Automate the tedious parts

**Recipes** do whole jobs. Long text is split and recombined, answers are validated and retried, and documents are treated as data, not instructions.

```bash
openwist do summarize report.pdf.txt --length medium --bullets
openwist do translate handbook.md --to Swahili -o handbook.sw.md
openwist do extract invoice.txt --field vendor --field "total=amount with currency" --field date
openwist do classify ticket.txt --label billing --label bug --label other
openwist do commit                      # a message for your staged changes; --apply commits it
openwist do review                      # review your uncommitted diff
openwist do changelog --since v1.2.0 --version-name 1.3.0
openwist do notes call.mp3              # recording in, notes out
```

**Batches** run one prompt over a whole file. Finished items are saved as they complete, so a crash, a rate limit or an empty balance never costs you the work already done: run the same command again and it continues.

```bash
openwist batch --in tickets.csv --prompt "Classify as billing, bug or other: {subject} {body}" --out tagged.csv
```

```python
res = ow.batch.run(load_items("tickets.csv"), prompt="Reply politely to: {body}", concurrency=8, checkpoint="replies.jsonl")
res.write_csv("replies.csv")        # spreadsheet-safe: model output never starts a formula
```

**Workflows** chain steps in a JSON file, and `openwist run` executes them. Steps: `ask`, `search`, `image`, `speech`, `transcribe`, `read`, `write`, `extract`, `summarize`, `translate`, `classify`, `set`, `map`. A workflow cannot run programs, cannot see your environment variables, and can only touch files inside its own folder.

```json
{
  "name": "meeting-notes",
  "inputs": { "audio": { "required": true } },
  "steps": [
    { "id": "t", "use": "transcribe", "file": "{{inputs.audio}}" },
    { "id": "n", "use": "ask", "prompt": "Write meeting notes with decisions and action items:\n{{t.text}}" },
    { "id": "w", "use": "write", "path": "notes.md", "content": "{{n.text}}" }
  ]
}
```

```bash
openwist run meeting-notes.json -i audio=call.mp3 --dry-run     # shows what would happen
openwist run meeting-notes.json -i audio=call.mp3
```

**Watch** a folder and process each new file as it lands: `openwist watch ./inbox --recipe summarize --out ./summaries`.

## Errors and retries

Every error is a typed exception carrying `status`, `code`, `type` and `message`.
`429` and `503` are retried (up to `max_retries`, default 3), waiting for the `Retry-After` the API sends plus a random second. `402` raises `InsufficientCreditError` and is never retried.

```python
from openwist import Openwist, RateLimitError, InsufficientCreditError
try:
    ow.ask("hello")
except InsufficientCreditError:
    print("Add credit in the console")
except RateLimitError as e:
    print("Try again in", e.retry_after, "seconds")
```

## Safety built in

- The key is only sent over `https` (or to `localhost`); other `http` addresses need `allow_insecure=True`.
- Redirects are never followed, so the key cannot be forwarded to another host.
- Keys never appear in `repr()`, errors or the saved config (which is created readable by you only).
- Workflows and the watcher only read and write inside their own folder and never overwrite without being told to.

## Details

Version 0.2.0 · Apache 2.0 · Base address `https://api.openwist.com/v1` · Timeout 60 s (`timeout=`) · Source: <https://github.com/Openwist/openwist-sdk>
