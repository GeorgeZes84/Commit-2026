// Deterministic Greek lines used when no LLM is configured or the LLM output fails validation.
// They never quote a review, so they are safe for any place.

const LINES = {
  intro: [
    "Από το SuiHub; Hackathon; Άσ' τα, αρχηγέ. Στην εποχή μου, όταν κάτι χαλούσε, το φτιάχναμε. Τώρα το λέτε startup. Κάτσε άνετα, ξέρω εγώ τον δρόμο.",
    "Καλώς τον, λεβέντη! Κλείσε σιγά την πόρτα, δεν είναι ψυγείο! Δέσε τη ζώνη, θα πάμε από τη γραφική."
  ],
  poi: [
    "Βλέπεις αυτή τη γειτονιά, μεγάλε; Όλοι βιάζονται και κανείς δεν ξέρει πού πάει.",
    "Ο χάρτης λέει στρίψε αριστερά. Εγώ κάνω πιάτσα εδώ τριάντα χρόνια, ρε συ. Ο χάρτης μένει εδώ τρία updates.",
    "Εδώ πέρα όλοι ξέρουν έναν πιο σύντομο δρόμο. Γι' αυτό έχει πάντα κόλλημα. Εγώ κόβω από μέσα."
  ],
  poiWithPlace: [
    "Βλέπεις το «{place}», αρχηγέ; Κάποιος μου είπε διάφορα γι' αυτό. Εγώ δεν έχω πάει ποτέ, αλλά άποψη έχω.",
    "Εδώ είναι το «{place}». Κάποιος μου είπε μια ιστορία γι' αυτό, αλλά ήταν σαν το μποτιλιάρισμα στην Πατησίων: δεν τελείωνε ποτέ.",
    "Το «{place}»! Κάθε βάρδια που περνάω λέω θα μπω. Τριάντα χρόνια λέω, μάστορα. Συνεχίζουμε."
  ],
  answer: [
    // Canned replies fit anything the passenger said (a question, a remark, a joke, a jab): they neither answer it nor
    // agree with it. He is busy with the traffic and will come back to it.
    "Άκου να δεις, φίλε μου. Έχω να σου πω πολλά γι' αυτό. Πρώτα όμως να βγούμε από το κόλλημα. Άντε, συνεχίζουμε!",
    "Στάσου μισό, μεγάλε. Ο μπροστινός πάει να μου κόψει τον δρόμο! Αυτό θα το πούμε στο φανάρι. Το ρολόι γράφει."
  ],
  arrival: [
    "Σύνταγμα, αρχηγέ! Η γραφική διαδρομή είναι δώρο, η κούρσα όχι. Πέντε αστέρια, παρακαλώ. Καλό βράδυ, φτάσατε!",
    "Ορίστε, στο Σύνταγμα, λεβέντη. Έχεις ψιλά; Γιατί ρέστα δεν έχω. Καλό βράδυ, φτάσατε!"
  ],
  arrivalCustom: [
    "«{destination}», αρχηγέ! Η γραφική διαδρομή είναι δώρο, η κούρσα όχι. Πέντε αστέρια, παρακαλώ. Καλό βράδυ, φτάσατε!",
    "Ορίστε, φτάσαμε στο «{destination}», λεβέντη. Έχεις ψιλά; Γιατί ρέστα δεν έχω. Καλό βράδυ, φτάσατε!"
  ]
};

// customDestination: the ride goes to a passenger's own destination (named in the line), not the built-in Syntagma route.
const DEFAULT_DESTINATION = "Προορισμός"; // a custom ride whose destination has no name

export function fallbackText(kind, { placeName, seed = 0, destination = null, customDestination = false } = {}) {
  const custom = kind === "arrival" && customDestination === true;
  const pool = custom ? LINES.arrivalCustom : kind === "poi" && placeName ? LINES.poiWithPlace : LINES[kind] ?? ["Φίλε μου, συνεχίζουμε."];
  const line = pool[Math.abs(seed) % pool.length];
  const dest = String(destination ?? "").trim().slice(0, 60) || DEFAULT_DESTINATION;
  return line.replace("{place}", () => String(placeName ?? "").slice(0, 60)).replace("{destination}", () => dest);
}
