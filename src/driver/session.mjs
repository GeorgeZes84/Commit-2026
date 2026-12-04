// Interactive ride session: the driver narrates a story built from the places' comments,
// beat by beat, and the passenger can interrupt with questions at any point.
// UI-agnostic: the terminal chat (scripts/driver-chat.mjs) and later the web app can both drive it.
//
//   const ride = createRideSession({ agent, places });
//   const { title, beat } = await ride.start();   // intro
//   await ride.ask("Γιατί πάμε από εδώ;");          // in-character answer, ride position unchanged
//   await ride.next();                              // next beat (place / arrival), null when finished

const MAX_HISTORY = 8;

export function createRideSession({ agent, places = [], destination = null }) {
  let story = null;
  let index = -1;
  const history = []; // { speaker: "driver" | "passenger", text }
  const byId = new Map(places.map((p, i) => [String(p.place_id ?? p.id ?? "place" + (i + 1)), p]));

  const remember = (speaker, text) => {
    history.push({ speaker, text });
    if (history.length > 40) history.shift();
  };
  const recent = () =>
    history.slice(-MAX_HISTORY).map((h) => (h.speaker === "passenger" ? "Επιβάτης: " : "Οδηγός: ") + h.text);

  // The place the taxi is at (or last passed), so questions are about what the passenger can see.
  const currentPlace = () => {
    for (let i = Math.min(index, (story?.beats.length ?? 0) - 1); i >= 0; i--) {
      const b = story.beats[i];
      if (b.kind === "poi") return byId.get(b.poiId) ?? null;
    }
    return null;
  };

  return {
    async start() {
      story = await agent.generateStory({ places, destination });
      index = 0;
      const beat = story.beats[0];
      remember("driver", beat.text);
      return { title: story.title, source: story.source, beat };
    },

    async next() {
      if (!story) throw Error("Call start() first");
      if (index >= story.beats.length - 1) return null;
      const beat = story.beats[++index];
      remember("driver", beat.text);
      return beat;
    },

    async ask(question) {
      if (!story) throw Error("Call start() first");
      const text = String(question ?? "").replace(/\s+/g, " ").trim();
      if (!text) return null;
      remember("passenger", text.slice(0, 180));
      const place = currentPlace();
      const line = await agent.generate({
        kind: "answer",
        question: text,
        place,
        comments: place ? (place.picks?.length ? place.picks : place.reviews ?? []) : [],
        destination,
        recent: recent(),
        seed: history.length
      });
      remember("driver", line.text);
      return line;
    },

    get place() { return currentPlace(); },
    get done() { return !!story && index >= story.beats.length - 1; },
    get history() { return history.slice(); }
  };
}
