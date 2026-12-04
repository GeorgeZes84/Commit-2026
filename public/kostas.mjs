const plain = text => text.toLocaleLowerCase("el").normalize("NFD").replace(/\p{M}/gu,"");

export function emotion(text) {
  const words = plain(text);
  if (/ελεος|νευρ|απαραδεκ|κορνα|εκνευρ|προσβολ|μποτιλιαρ/.test(words)) return 3;
  if (/χαχα|αστει|γελα|πλακα|χιουμορ/.test(words)) return 1;
  if (/[;;?]|σιγα μη|αμφιβαλλ|σοβαρα|λαθος/.test(words)) return 2;
  return 0;
}

export function mouth(chars, i) {
  const c = plain(chars[i] || "");
  const pair = plain((chars[i-1] || "") + c);
  if (/ου$/.test(pair) || /[οωou]/.test(c)) return 3;
  if (/αι$|ει$|οι$/.test(pair)) return 1;
  if (/[αa]/.test(c)) return 2;
  if (/[\sμπβmpb]/.test(c) || !/\p{L}/u.test(c)) return 0;
  return 1;
}

let frame;
function pose(row, col) {
  document.getElementById("kostas").style.backgroundPosition = (col*100/3)+"% "+(row*100/3)+"%";
}
export function rest() {
  cancelAnimationFrame(frame);
  pose(0,0);
}
export function animate(audio, alignment, text) {
  const row = emotion(text);
  const starts = alignment?.character_start_times_seconds || [];
  const ends = alignment?.character_end_times_seconds || [];
  const chars = alignment?.characters || [];
  let i = 0;
  function tick() {
    const t = audio.currentTime;
    while (i+1 < starts.length && starts[i+1] <= t) i++;
    const speaking = !audio.paused && t >= starts[i] && t < ends[i];
    pose(row, speaking ? mouth(chars,i) : 0);
    if (!audio.ended) frame = requestAnimationFrame(tick);
  }
  tick();
}
