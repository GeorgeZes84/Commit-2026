// Ride with the driver in the terminal and talk to him.
//   node --env-file-if-exists=.env scripts/driver-chat.mjs [source] [count]
// source: folder of per-place files (default data/raw/places) or a { places: [...] } file.
// Enter = keep driving, type text = ask the driver, /quit = get out of the taxi.
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { fileURLToPath } from "node:url";
import { createDriverAgent } from "../src/driver/agent.mjs";
import { openAIChat } from "../src/driver/llm.mjs";
import { loadPlaces } from "../src/driver/places.mjs";
import { createRideSession } from "../src/driver/session.mjs";

const source = process.argv[2] ?? fileURLToPath(new URL("../data/raw/places", import.meta.url));
const places = loadPlaces(source, { first: Number(process.argv[3] ?? 3) });
const agent = createDriverAgent({
  complete: openAIChat({ apiKey: process.env.OPENAI_API_KEY, model: process.env.OPENAI_MODEL || "gpt-4o-mini" }),
  logger: { warn: (...a) => console.error("  (" + a.join(" ") + ")") }
});
const ride = createRideSession({ agent, places, destination: process.env.AUA_DESTINATION ?? "Μοναστηράκι" });
const names = Object.fromEntries(places.map((p, i) => [String(p.place_id ?? p.id ?? "place" + (i + 1)), p.name]));

const say = (line) => {
  const where = line.kind === "poi" ? `📍 ${names[line.poiId] ?? ""}\n` : "";
  const tag = line.source === "llm" ? "" : `  [${line.source}${line.reason ? ": " + line.reason : ""}]`;
  console.log(`\n${where}🚕 Οδηγός: ${line.text}${tag}`);
};

if (!process.env.OPENAI_API_KEY) console.log("(No OPENAI_API_KEY: using fixed backup lines.)");
console.log(`Route: SuiHub → ${places.map((p) => p.name).join(" → ")}`);
console.log("Enter = συνέχισε · γράψε κάτι = μίλα στον οδηγό · /quit = έξοδος");

const rl = createInterface({ input: stdin, output: stdout });
const { title, beat } = await ride.start();
console.log(`\n=== ${title} ===`);
say(beat);

const prompt = () => stdout.write(ride.done ? "\nΕσύ (Enter ή /quit για έξοδο): " : "\nΕσύ: ");
prompt();
// Reading lines as a stream works both for a person typing and for piped input.
for await (const raw of rl) {
  const input = raw.trim();
  if (input === "/quit" || input === "/q") break;
  if (input) {
    say(await ride.ask(input));
  } else {
    const next = await ride.next();
    if (!next) break;
    say(next);
  }
  prompt();
}
rl.close();
console.log("\n🚕 Τέλος διαδρομής.");
