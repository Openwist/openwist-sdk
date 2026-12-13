# Openwist SDK

Official client libraries for the [Openwist Developer Platform](https://platform.openwist.com): one client for the Exa API, Openwist's open-weight models, datasets and developer tools.

| | Package | Install |
|---|---|---|
| Python 3.9+ | [`openwist`](https://pypi.org/project/openwist/) | `pip install openwist` |
| JavaScript (Node 18+, edge runtimes) | [`@openwist/sdk`](https://www.npmjs.com/package/@openwist/sdk) | `npm install @openwist/sdk` |

Both have no required dependencies. Create an API key in the [console](https://platform.openwist.com/console/keys) and export it as `OPENWIST_API_KEY`.

```python
from openwist import Openwist

ow = Openwist()
print(ow.ask("Explain why the sum of two odd numbers is even."))
```

```js
import { Openwist } from "@openwist/sdk";

const ow = new Openwist();
console.log(await ow.ask("Explain why the sum of two odd numbers is even."));
```

What is in it: chat completions with streaming; images, speech, transcription and web search; conversations that remember; automatic retries that honour `Retry-After`; typed errors (`RateLimitError`, `InsufficientCreditError` and others); the open-weight model catalogue (Chelone, Logistes, Glaux, Aletheia, Anan-1, Sophia) with Hugging Face, GGUF and Ollama details; the Theo dataset catalogue; in Python the Modelfile Lint, owistscribe and Nia tools; and a command line (`openwist chat | ask | image | speak | transcribe | search | do | batch | run | watch | models | datasets | doctor`) with batch runs, ready-made recipes and JSON workflows for repetitive jobs.

Full documentation: [SDK guide](https://platform.openwist.com/tools/sdk) and [API reference](https://platform.openwist.com/docs/api).

## Repository layout

| Folder | What |
| --- | --- |
| [`python/`](python) | The `openwist` package for PyPI |
| [`js/`](js) | The `@openwist/sdk` package for npm |
| [`gateway/`](gateway) | The `/v1` media and search endpoints (`v1_media.py`), their tests and the API spec; deployed with the Exa backend |
| [`scripts/`](scripts) | Release checks and the push helper |

## Development

```bash
cd python && python -m pip install -r requirements-test.txt && python -m pytest    # Python tests
cd gateway && python -m pytest                                                       # gateway tests
cd js && npm test                                                                    # JavaScript tests
```

Pull requests are welcome. Please include tests. Do not commit API keys. Releases are published by GitHub Actions without any token; see [RELEASING.md](RELEASING.md).

## Security

Report vulnerabilities privately, see [SECURITY.md](SECURITY.md).

## Licence

Apache 2.0. See [LICENSE](python/LICENSE).
