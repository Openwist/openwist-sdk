# openwist

One client for the Exa API, Openwist's open-weight models, datasets and developer tools. No required dependencies.

```bash
pip install openwist
export OPENWIST_API_KEY="exa_sk_..."   # create one at https://platform.openwist.com/console/keys
```

```python
from openwist import Openwist

ow = Openwist()
print(ow.ask("Explain why the sum of two odd numbers is even."))
for piece in ow.stream("Write a haiku about the Rift Valley."):
    print(piece, end="", flush=True)
```

- `ow.chat.completions.create(...)` the full chat completions call (`stream=True` for chunks).
- `ow.models.list()` hosted models; `ow.models.open()` / `.get("chelone")` the open-weight catalogue (needs no key).
- `ow.datasets.list()` / `.get()` / `.load("theo", "ev", split="train")` (extra: `openwist[data]`).
- `ow.tools.lint()` / `.scribe()` / `.nia` (extra: `openwist[tools]`).
- `429` and `503` are retried with the `Retry-After` the API sends (`max_retries`, default 3). `402` raises `InsufficientCreditError` and is never retried.
- Keys are only ever sent over https (http only for localhost). Do not put a key in browser code.

Command line: `openwist ask "..."`, `openwist models`, `openwist datasets`, `openwist doctor`.

Licence: Apache 2.0.
