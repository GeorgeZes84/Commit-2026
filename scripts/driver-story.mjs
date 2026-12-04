// Build one connected driver story from the first N places (closest to SuiHub, with comments).
//   node --env-file-if-exists=.env scripts/driver-story.mjs [source] [count] [--json]
// source: a folder of per-place files (default data/raw/places) or a { places: [...] } file.
// Uses OPENAI_API_KEY if set; otherwise prints the fallback story.
import { fileURLToPath } from "node:url";
import { createDriverAgent } from "../src/driver/agent.mjs";
import { openAIChat } from "../src/driver/llm.mjs";
import { loadPlaces } from "../src/driver/places.mjs";

const args = process.argv.slice(2).filter((a) => a !== "--json");
const asJson = process.argv.includes("--json");
const source = args[0] ?? fileURLToPath(new URL("../data/raw/places", import.meta.url));
const count = Number(args[1] ?? 3);

const places = loadPlaces(source, { first: count });
const agent = createDriverAgent({
  complete: openAIChat({ apiKey: process.env.OPENAI_API_KEY, model: process.env.OPENAI_MODEL || "gpt-4o-mini" }),
  logger: console
});
const story = await agent.generateStory({ places, destination: process.env.AUA_DESTINATION ?? "Μοναστηράκι" });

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
