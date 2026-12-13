/** The catalogue that ships with the SDK (models, datasets, hosted model prices). Same data as the Python SDK. */
export default {
 "models": [
  {
   "slug": "chelone",
   "name": "Chelone 1.0",
   "family": "Chelone",
   "kind": "open-weight",
   "status": "Released",
   "tagline": "Engineering and advanced mathematics",
   "summary": "Works problems step by step and calls deterministic tools for the arithmetic, unit conversion and code it should not guess.",
   "base": "LiquidAI/LFM2.5-1.2B-Instruct",
   "params": "About 1.2B",
   "license": "LFM Open License v1.0",
   "repo": "Openwist/Chelone-1.0",
   "gguf": "Openwist/Chelone-1.0-GGUF",
   "gguf_quant": "Q8_0",
   "ollama": [
    "ollama run Openwist/chelone"
   ],
   "hf_url": "https://huggingface.co/Openwist/Chelone-1.0",
   "gguf_url": "https://huggingface.co/Openwist/Chelone-1.0-GGUF"
  },
  {
   "slug": "logistes",
   "name": "Logistes 1.0",
   "family": "Logistes",
   "kind": "open-weight",
   "status": "Released",
   "tagline": "Business and accounting",
   "summary": "Reads, writes and formats spreadsheets through tool calls, checked against a spreadsheet simulator during training.",
   "base": "LiquidAI/LFM2.5-1.2B-Instruct",
   "params": "About 1.2B",
   "license": "LFM Open License v1.0",
   "repo": "Openwist/Logistes-1.0",
   "gguf": "Openwist/Logistes-1.0-GGUF",
   "gguf_quant": "Q8_0",
   "ollama": [],
   "hf_url": "https://huggingface.co/Openwist/Logistes-1.0",
   "gguf_url": "https://huggingface.co/Openwist/Logistes-1.0-GGUF"
  },
  {
   "slug": "glaux",
   "name": "Glaux 1.0",
   "family": "Glaux",
   "kind": "open-weight",
   "status": "Released",
   "tagline": "Virtual assistant that knows when to hand over",
   "summary": "Answers everyday support questions, searches the web and retrieves pages, and calls request_human_support when a complaint, account or safety matter needs a person.",
   "base": "LiquidAI/LFM2.5-1.2B-Instruct",
   "params": "About 1B (F16)",
   "license": "LFM Open License v1.0",
   "repo": "Openwist/Glaux-1.0",
   "gguf": "Openwist/Glaux-1.0-GGUF",
   "gguf_quant": "Q8_0",
   "ollama": [
    "ollama run Openwist/glaux"
   ],
   "hf_url": "https://huggingface.co/Openwist/Glaux-1.0",
   "gguf_url": "https://huggingface.co/Openwist/Glaux-1.0-GGUF"
  },
  {
   "slug": "aletheia",
   "name": "Aletheia 1.0",
   "family": "Aletheia",
   "kind": "open-weight",
   "status": "Released",
   "tagline": "General assistant",
   "summary": "A general-purpose assistant of about 1B parameters. The Q8_0 GGUF is 1.25 GB and runs on a laptop.",
   "base": "LiquidAI/LFM2.5-1.2B-Base (via an intermediate LFM2.5-1.2B-Instruct fine-tune)",
   "params": "About 1B (architecture lfm2)",
   "license": "LFM Open License v1.0",
   "repo": "Openwist/Aletheia-1.0",
   "gguf": "Openwist/Aletheia-1.0-GGUF",
   "gguf_quant": "Q8_0",
   "ollama": [
    "ollama run Openwist/aletheia"
   ],
   "hf_url": "https://huggingface.co/Openwist/Aletheia-1.0",
   "gguf_url": "https://huggingface.co/Openwist/Aletheia-1.0-GGUF"
  },
  {
   "slug": "anan-1",
   "name": "Anan-1",
   "family": "Anan",
   "kind": "earlier",
   "status": "Earlier release",
   "tagline": "Software engineering, maths and science",
   "summary": "Open weights for software engineering, mathematics, physics, neuroscience and technical writing. 8K context, 1.1 GB.",
   "ollama": [
    "ollama run LimitAI/anan-1"
   ],
   "hf_url": "https://ollama.com/LimitAI/anan-1",
   "url": "https://ollama.com/LimitAI/anan-1",
   "ctx": "8K",
   "size": "1.1 GB"
  },
  {
   "slug": "sophia",
   "name": "Sophia",
   "family": "Sophia",
   "kind": "earlier",
   "status": "Earlier release",
   "tagline": "Conversation",
   "summary": "A conversational open model with a 128K context window, Apache 2.0 licence, 1.1 GB.",
   "license": "Apache 2.0",
   "ollama": [
    "ollama run LimitAI/sophia"
   ],
   "hf_url": "https://ollama.com/LimitAI/sophia",
   "url": "https://ollama.com/LimitAI/sophia",
   "ctx": "128K",
   "size": "1.1 GB"
  }
 ],
 "datasets": [
  {
   "slug": "theo",
   "name": "Theo",
   "status": "Released 13 November 2026",
   "license": "CC BY 4.0",
   "tagline": "Teaching small models to use engineering tools instead of guessing",
   "summary": "36,349 conversations that teach small models to call deterministic engineering tools, ask for missing inputs, report assumptions and warnings, and refuse to defeat safety protections.",
   "repo": "Openwist/Theo",
   "url": "https://huggingface.co/datasets/Openwist/Theo",
   "total": 36349,
   "attribution": "Theo by Openwist (https://openwist.com), licensed under CC BY 4.0.",
   "download": "hf download Openwist/Theo --repo-type dataset --local-dir theo",
   "size": "124 MB",
   "program": "Project Open-ATLAS (first release)",
   "configs": [
    "ev",
    "humanoid",
    "code"
   ],
   "attribution_notes": [
    "Commercial use is allowed. You must credit the creator.",
    "If you filter, translate or add records, say so.",
    "If you train a model on the dataset, name the dataset in the model card.",
    "Do not suggest that Openwist endorses your product or model."
   ]
  }
 ],
 "api_models": {
  "exa-swift": {
   "name": "Swift",
   "input_per_million": 0.016,
   "output_per_million": 0.064,
   "best_for": "Quick everyday answers, extraction and classification",
   "about": "The quickest and cheapest. Summaries, tagging, extraction, short answers, routing."
  },
  "exa-sage": {
   "name": "Sage",
   "input_per_million": 0.08,
   "output_per_million": 0.32,
   "best_for": "Reasoning, writing and code (default)",
   "about": "The everyday model. Reasoning, writing, analysis and code. The default."
  },
  "exa-apex": {
   "name": "Apex",
   "input_per_million": 0.4,
   "output_per_million": 1.6,
   "best_for": "Plans, runs and checks its own work on the hardest tasks",
   "about": "The most capable and most costly. It plans, works through steps and checks its own work before it answers."
  }
 }
};
