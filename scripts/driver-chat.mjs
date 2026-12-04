// Ride with the driver in the terminal and talk to him.
//   node --env-file-if-exists=.env scripts/driver-chat.mjs [source] [count]
// source (default: data/routes/suihub_to_parliament.json, all 10 stops in driving order), or
// data/places_ready.json, or a folder of per-place raw files such as data/raw/places (first 3).
// Enter = keep driving, type text = talk to the driver, /quit = get out of the taxi.
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { fileURLToPath } from "node:url";
import { createDriverAgent } from "../src/driver/agent.mjs";
import { openAIChat } from "../src/driver/llm.mjs";
import { loadRide } from "../src/driver/places.mjs";
import { createRideSession } from "../src/driver/session.mjs";

const source = process.argv[2] ?? fileURLToPath(new URL("../data/routes/suihub_to_parliament.json", import.meta.url));
const count = process.argv[3] ? Number(process.argv[3]) : undefined;
const { places, destination: routeDestination } = loadRide(source, { first: count });
const destination = process.env.AUA_DESTINATION ?? routeDestination ?? "Μοναστηράκι";

const agent = createDriverAgent({
  complete: openAIChat({ apiKey: process.env.OPENAI_API_KEY, model: process.env.OPENAI_MODEL || "gpt-4o-mini" }),
  logger: { warn: (...a) => console.error("  (" + a.join(" ") + ")") }
});
const ride = createRideSession({ agent, places, destination, stops: Number(process.env.AUA_STOPS) || 4 });

const say = (line) => {
  const where = line.stop ? `📍 ${line.stop.number}/${line.stop.of} ${line.stop.name}\n` : "";
  const tag = line.source === "llm" ? "" : `  [${line.source}${line.reason ? ": " + line.reason : ""}]`;
  console.log(`\n${where}🚕 Οδηγός: ${line.text}${tag}`);
};

if (!process.env.OPENAI_API_KEY) console.log("(Δεν υπάρχει OPENAI_API_KEY: ο οδηγός λέει έτοιμες εφεδρικές ατάκες.)");

console.log("Enter = συνέχισε · γράψε κάτι = μίλα στον οδηγό · /quit = έξοδος");

const rl = createInterface({ input: stdin, output: stdout });
// Start listening for lines right away, so nothing typed while the driver is thinking is lost.
const lines = rl[Symbol.asyncIterator]();
const intro = await ride.start();
console.log(`Διαδρομή: SuiHub → ${ride.plan.stops.map((s) => s.name).join(" → ")} → ${destination}`);
if (ride.plan) console.log(`
=== ${ride.plan.title} ===
${ride.plan.premise}`);
say(intro);

const prompt = () => stdout.write(ride.done ? "\nΕσύ (Enter ή /quit για έξοδο): " : "\nΕσύ: ");
prompt();
// Reading lines as a stream works both for a person typing and for piped input.
for await (const raw of lines) {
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
