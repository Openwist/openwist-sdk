# @openwist/sdk

One client for the Exa API and Openwist's open-weight model and dataset catalogue. Zero dependencies. Node 18+, browsers' `fetch` runtimes and edge runtimes.

```bash
npm install @openwist/sdk
export OPENWIST_API_KEY="exa_sk_..."   # create one at https://platform.openwist.com/console/keys
```

```js
import { Openwist } from "@openwist/sdk";

const ow = new Openwist();
console.log(await ow.ask("Explain why the sum of two odd numbers is even."));
for await (const piece of ow.stream("Write a haiku about the Rift Valley.")) process.stdout.write(piece);
```

- `ow.chat.completions.create({...})` the full call (`stream: true` returns an async iterable of chunks).
- `ow.models.list()` hosted models; `ow.models.open()` / `.get("chelone")` the open-weight catalogue (no key needed).
- `ow.datasets.list()` / `.get("theo")` the dataset catalogue. To load records, use the Python SDK or the Hugging Face libraries.
- `429` and `503` are retried honouring `Retry-After` (`maxRetries`, default 3). `402` throws `InsufficientCreditError` and is never retried.
- Keys travel only over https (http only for localhost). Never put a key in browser code; call the API from your server.

Licence: Apache 2.0.
