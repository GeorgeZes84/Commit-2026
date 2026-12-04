// Build one connected driver story along the prototype route (default: SuiHub → Parliament, 10 stops).
//   node --env-file-if-exists=.env scripts/driver-story.mjs [source] [count] [--json]
// source: a route file (default data/routes/suihub_to_parliament.json), a folder of per-place files (first 3)
// or a { places: [...] } file such as data/places_ready.json.
// Uses OPENAI_API_KEY if set; otherwise prints the fallback story.
import { fileURLToPath } from "node:url";
import { createDriverAgent } from "../src/driver/agent.mjs";
import { openAIChat } from "../src/driver/llm.mjs";
import { loadRide } from "../src/driver/places.mjs";

const args = process.argv.slice(2).filter((a) => a !== "--json");
const asJson = process.argv.includes("--json");
const source = args[0] ?? fileURLToPath(new URL("../data/routes/suihub_to_parliament.json", import.meta.url));
const count = args[1] ? Number(args[1]) : undefined;

const { places, destination } = loadRide(source, { first: count });
const agent = createDriverAgent({
  complete: openAIChat({ apiKey: process.env.OPENAI_API_KEY, model: process.env.OPENAI_MODEL || "gpt-4o-mini" }),
  logger: console
});
const story = await agent.generateStory({ places, destination: process.env.AUA_DESTINATION ?? destination ?? "Μοναστηράκι" });

if (asJson) {
  console.log(JSON.stringify(story, null, 1));
} else {
  console.log(`Places: ${places.map((p) => `${p.name} (${p.distance_m ?? "?"} m)`).join(" → ")}`);
  console.log(`\n=== ${story.title} === (${story.source})`);
  const names = Object.fromEntries(places.map((p) => [String(p.place_id ?? p.id), p.name]));
  for (const b of story.beats) {
    const tag = b.kind === "poi" ? "poi: " + (names[b.poiId] ?? b.poiId) : b.kind;
    const meta = [b.source, b.contextType, b.usedCommentIds.length ? b.usedCommentIds.length + " review(s)" : null, b.reason].filter(Boolean).join(", ");
    console.log(`\n[${tag}] (${meta})\n${b.text}`);
  }
}
