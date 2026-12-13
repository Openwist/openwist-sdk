# Openwist SDK 0.2.0: release bundle

## What is in this bundle

| Path | What |
|---|---|
| `python/` | PyPI package `openwist` 0.2.0 (source, tests, README, LICENSE) |
| `js/` | npm package `@openwist/sdk` 0.2.0 (source, types, tests, README, CHANGELOG, docs/PACKAGE-MANAGERS.md) |
| `gateway/` | `v1_media.py` (the four new API endpoints), its tests, and `API-SPEC.md` |
| `dist/openwist-0.2.0-py3-none-any.whl` | built wheel |
| `dist/openwist-sdk-0.2.0.tgz` | built npm tarball |

## New in 0.2.0

Images, text to speech, transcription, web search (`ow.answer` grounds an answer in results); conversations that remember and trim themselves; a chat command line plus `ask/image/speak/transcribe/search`; automation: `batch` (concurrent, resumable, CSV-safe), nine recipes, JSON workflows, `watch`; typed errors with safe retries; key saved with owner-only permissions. Zero required dependencies on both sides. JavaScript works in Node 18+, browsers and edge runtimes, and installs with npm, pnpm, Yarn and Bun.

## Publish

Publishing is done by GitHub Actions with trusted publishing: no tokens, and each release waits for your approval.
Follow `RELEASING.md` (one-time setup on GitHub, PyPI and npm), then:

```bash
./scripts/push-to-github.sh          # pushes branch sdk-0.2.0 and opens a pull request; never writes to main
# merge the pull request when CI is green, then:
git tag -s python-v0.2.0 -m "Python 0.2.0" && git push origin python-v0.2.0
git tag -s js-v0.2.0 -m "JavaScript 0.2.0"  && git push origin js-v0.2.0
```

The branch replaces the 0.1.0 tree in the pull request (the diff shows every change). I rebuilt 0.2.0 from the
0.1.0 source, and the 0.1.0 test suites run unchanged in the new tree (apart from three deliberate changes listed in CHANGELOG.md).

## What was verified, and what was not

Verified here: Python 113 tests, JavaScript 110 tests and gateway 31 tests pass (including the 0.1.0 suites, kept as legacy tests); the same JS tests pass under Bun; TypeScript types compile in strict mode; 20 deliberate code breaks (redirect following, https check, path confinement, CSV safety, retry on 402, prompt-injection tag stripping, file modes and more) were all caught by the tests; the npm tarball installs and runs under npm, pnpm, Yarn 1 and Bun; the wheel builds and imports.

Not verified: the new endpoints against the production gateway and real providers (not in this workspace); the real APIs of `owist_modelfile_lint`, `owistscribe` and `nia_safety` behind `ow.tools` (written from the documentation); a live catalogue refresh from platform.openwist.com (offline fallback only); Yarn 2+/Berry; actual publishing.

## Compatibility with 0.1.0

Existing calls (`ask`, `stream`, `chat.completions.create`, `models`, `datasets`, `tools`) keep their names and behaviour. If you have 0.1.1 code that relied on something not in the documented contract, test before publishing.
