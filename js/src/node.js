/** @openwist/sdk/node: everything in the main entry point plus file helpers, workflows and the CLI building blocks. */
import { Openwist as Core } from "./client.js";
import { nodeIO } from "./nodeio.js";
import { Workflows } from "./workflow.js";

export * from "./index.js";
export { loadItems, readTextFile, parseCsv } from "./nodeio.js";
export { Workflow, Workflows, WorkflowError, fill, STEP_FIELDS } from "./workflow.js";

/** Same client, with file access switched on: images and speech `.save()`, `audio.transcribe(path)`,
 *  `conversation.save/load`, batch checkpoints and result files, and `ow.workflows`. */
export class Openwist extends Core {
  constructor(opts = {}) {
    super({ ...opts, io: nodeIO });
    this.workflows = new Workflows(this);
  }
}
