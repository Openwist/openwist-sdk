# Changelog

Python (`openwist`) and JavaScript (`@openwist/sdk`) are released together with matching version numbers; this file covers both.

## 0.2.0

- **Images**: `ow.images.generate()` and `openwist image`.
- **Voice**: `ow.audio.transcribe()` and `ow.audio.speech()` (long text is split and joined), `openwist transcribe`, `openwist speak`.
- **Web search**: `ow.search()`, `ow.answer()` with sources, `web: true` on `ask`, `stream` and conversations, `openwist search`.
- **Chat in the terminal**: `openwist chat` with slash commands, saved chats and web grounding; `ow.conversation()` in code.
- **Automation**: nine recipes (`openwist do ...`), a resumable batch runner, JSON workflows, a folder watcher.
- **CLI**: `login`, `logout`, `config`, `doctor`; the key is stored readable by you only.
- **Safety**: no redirects followed, https-only keys, workflows confined to their folder, spreadsheet-safe CSV, search results and documents treated as data.
- Typed errors now include `MissingApiKeyError`, `APITimeoutError`, `OverloadedError` (a `ServerError`); all HTTP errors are `APIStatusError`, as in 0.1.
- The open-weight catalogue now lists Anan-1 and Sophia. `ow.refreshCatalog()` (JavaScript) / `refresh=True` (Python) reads the live catalogue; `models.open()`, `models.get()` and `datasets.list()` stay synchronous in JavaScript.
- Requires the matching `/v1` endpoints: `POST /v1/images/generations`, `/v1/audio/transcriptions`, `/v1/audio/speech`, `/v1/search`.

**Changed from 0.1.0, on purpose**
- `openwist` exits 1 when the API returns an error (0.1.0 used 2). Exit code 2 now means wrong usage, and 3 means some batch items failed.
- A request is retried after a connection failure only when nothing was sent (refused connection, DNS failure), so a chat call cannot be sent twice.
- `openwist ask "question"` no longer reads piped input unless you add `-`.
- JavaScript: new entry point `@openwist/sdk/node` for files, workflows and the CLI helpers; the main entry stays browser-safe. Types now ship as `index.d.ts` (deep imports were never supported).

The 0.1.0 test suites run unchanged, apart from the changes above, as `python/tests/test_legacy_010.py` and `js/test/legacy.test.js`.

## 0.1.0
First release: chat completions and streaming, retries, typed errors, open-weight model and dataset catalogue, tool wrappers (Python), command line (Python).
