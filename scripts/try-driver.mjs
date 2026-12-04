// Try the driver agent from the terminal:
//   node --env-file-if-exists=.env scripts/try-driver.mjs [placesJson] [question]
// Uses OPENAI_API_KEY if set; otherwise prints the mock/fallback lines.
import { readFileSync } from "node:fs";
import { createDriverAgent } from "../src/driver/agent.mjs";
import { openAIChat } from "../src/driver/llm.mjs";

const file = process.argv[2] ?? new URL("../test/fixtures/driver_places.json", import.meta.url);
const question = process.argv[3] ?? "Γιατί πάμε από λάθος δρόμο;";
const places = JSON.parse(readFileSync(file, "utf8")).places.slice(0, 3);
const agent = createDriverAgent({
  complete: openAIChat({ apiKey: process.env.OPENAI_API_KEY, model: process.env.OPENAI_MODEL || "gpt-4o-mini" }),
  logger: console
});

const recent = [];
const show = (label, line) => {
  recent.push(line.text);
  console.log(`\n[${label}] (${line.source}, ${line.contextType}${line.usedCommentIds.length ? ", uses " + line.usedCommentIds.length + " review" : ""})\n${line.text}`);
};

show("intro", await agent.generate({ kind: "intro", destination: "Μοναστηράκι" }));
for (const [i, place] of places.entries()) {
  show("poi: " + place.name, await agent.generate({ kind: "poi", place, comments: place.picks, recent, seed: i }));
}
show("answer", await agent.generate({ kind: "answer", place: places.at(-1), question, recent }));
show("arrival", await agent.generate({ kind: "arrival", destination: "Μοναστηράκι", recent }));
