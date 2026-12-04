// Interactive ride session: the driver narrates the route stop by stop from each place's
// reviews, and the passenger can interrupt with questions at any point.
// Each line is generated when the taxi reaches it, with the recent conversation as context,
// so the story builds up (callbacks, running gags) and reacts to what the passenger said.
// UI-agnostic: the terminal chat (scripts/driver-chat.mjs) and later the web app can both drive it.
//
//   const ride = createRideSession({ agent, places, destination });
//   const intro = await ride.start();             // pickup intro
//   await ride.ask("Γιατί πάμε από εδώ;");          // in-character answer, ride position unchanged
//   await ride.next();                              // next stop / arrival, null when finished

const MAX_RECENT = 8;

export function createRideSession({ agent, places = [], destination = null }) {
  // Ride steps: intro, one per place, arrival. step = index of the last step spoken (-1 = not started).
  const steps = [{ kind: "intro" }, ...places.map((place) => ({ kind: "poi", place })), { kind: "arrival" }];
  let step = -1;
  const history = []; // { speaker: "driver" | "passenger", text, kind }

  const remember = (speaker, text, kind) => {
    history.push({ speaker, text, kind });
    if (history.length > 60) history.shift();
  };
  const recent = () =>
    history.slice(-MAX_RECENT).map((h) => (h.speaker === "passenger" ? "Επιβάτης: " : "Οδηγός: ") + h.text);
  const commentsOf = (place) => (place?.picks?.length ? place.picks : place?.comments ?? place?.reviews ?? []);

  // The place the taxi is at (or last passed), so questions are about what the passenger can see.
  const currentPlace = () => {
    for (let i = step; i >= 0; i--) if (steps[i].kind === "poi") return steps[i].place;
    return null;
  };

  async function speak(i) {
    const s = steps[i];
    const line = await agent.generate({
      kind: s.kind,
      place: s.place ?? null,
      comments: s.kind === "poi" ? commentsOf(s.place) : [],
      destination,
      recent: recent(),
      seed: i
    });
    step = i;
    remember("driver", line.text, s.kind);
    return { ...line, stop: s.kind === "poi" ? { number: i, of: places.length, name: s.place.name } : null };
  }

  return {
    start() {
      if (step >= 0) throw Error("Ride already started");
      return speak(0);
    },

    next() {
      if (step < 0) throw Error("Call start() first");
      if (step >= steps.length - 1) return Promise.resolve(null);
      return speak(step + 1);
    },

    async ask(question) {
      if (step < 0) throw Error("Call start() first");
      const text = String(question ?? "").replace(/\s+/g, " ").trim().slice(0, 180);
      if (!text) return null;
      remember("passenger", text, "question");
      const place = currentPlace();
      const line = await agent.generate({
        kind: "answer",
        question: text,
        place,
        comments: commentsOf(place),
        destination,
        recent: recent(),
        seed: history.length
      });
      remember("driver", line.text, "answer");
      return line;
    },

    get place() { return currentPlace(); },
    get done() { return step >= steps.length - 1; },
    get history() { return history.slice(); }
  };
}
