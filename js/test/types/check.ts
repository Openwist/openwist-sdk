import { Openwist, RateLimitError, InsufficientCreditError, type ChatCompletion } from "@openwist/sdk";
import { Openwist as NodeOpenwist, Workflow } from "@openwist/sdk/node";

async function main() {
  const ow = new Openwist({ apiKey: "k", maxRetries: 2 });
  const s: string = await ow.ask("hi", { web: true, model: "swift" });
  const r: ChatCompletion = await ow.chat.completions.create({ model: "exa-sage", messages: [{ role: "user", content: "x" }] });
  const text: string | null | undefined = r.choices[0]?.message.content;
  for await (const chunk of await ow.chat.completions.create({ messages: [{ role: "user", content: "x" }], stream: true })) { const p: string | undefined = chunk.choices[0]?.delta.content; void p; }
  for await (const piece of ow.stream("x")) { const q: string = piece; void q; }
  const imgs = await ow.images.generate("lion", { n: 2, style: "logo", size: "1024x768" });
  const b: Uint8Array = imgs[0]!.bytes;
  const t = await ow.audio.transcribe(new Uint8Array(3), { language: "sw" });
  const sp = await ow.audio.speech("hi", { voice: "diana" });
  for (const h of await ow.search("x")) { const u: string = h.url; void u; }
  const a = await ow.answer("x"); const srcs: string[] = a.sources.map((x) => x.url);
  const c = ow.conversation({ system: "s" }); const reply: string = await c.say("x");
  const res = await ow.batch.run(["a"], { prompt: "{input}", concurrency: 2 }); const outs: (string | null)[] = res.outputs();
  const rec = await ow.recipes.extract("t", ["a"]); const sum: string = await ow.recipes.summarize("t", { length: "long" });
  const m = await ow.models.get("chelone");
  try { await ow.ask("x"); } catch (e) { if (e instanceof RateLimitError) { const n: number | null = e.retryAfter; void n; } else if (e instanceof InsufficientCreditError) { void e.status; } }
  const nw = new NodeOpenwist(); const wf: Workflow = nw.workflows.load({ steps: [{ use: "ask", prompt: "x" }] }); await wf.run({}, { dryRun: true });
  void [s, text, b, t, sp, srcs, reply, outs, rec, sum, m];
  // @ts-expect-error: an unknown voice is rejected at compile time
  await ow.audio.speech("x", { voice: "bob" });
  // @ts-expect-error: messages must have a known role
  await ow.chat.completions.create({ messages: [{ role: "tool", content: "x" }] });
}
void main;
