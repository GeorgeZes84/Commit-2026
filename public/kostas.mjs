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

// Crop in the painting's native 1672 × 941 coordinates. The lip line slopes 15°.
const jaw = document.getElementById("jaw");
const surface = jaw.getContext("2d");
const portrait = new Image();
const poses = [];
portrait.onload = () => {
  const crop = document.createElement("canvas");
  crop.width = jaw.width;
  crop.height = jaw.height;
  const painter = crop.getContext("2d");
  painter.translate(80, 50);
  painter.rotate(-Math.PI / 12);
  painter.drawImage(portrait, -1104, -691);
  // Move the painted lower lip, tapering displacement at both mouth corners.
  for (const opening of [0, 4, 12, 8]) {
    const tile = document.createElement("canvas");
    tile.width = crop.width;
    tile.height = crop.height;
    const ctx = tile.getContext("2d");
    ctx.drawImage(crop, 0, 0);
    ctx.fillStyle = "#51271c";
    for (let x = 25; x < 135; x++) {
      const curve = Math.sin(Math.PI * (x - 25) / 110);
      const offset = Math.round(opening * curve);
      if (!offset) continue;
      const seam = Math.round(49 + 2 * curve);
      ctx.fillRect(x, seam, 1, offset);
      ctx.drawImage(crop, x, seam, 1, 100-seam, x, seam+offset, 1, 100-seam-offset);
    }
    poses.push(tile);
  }
};
portrait.src = "/img/ride.jpg";

let frame;
function pose(row, col) {
  if (col && poses[col]) surface.drawImage(poses[col], 0, 0);
  else surface.clearRect(0, 0, jaw.width, jaw.height);
  document.getElementById("kostas").style.backgroundPosition = (col*100/3)+"% "+(row*100/3)+"%";
}
export function rest() {
  cancelAnimationFrame(frame);
  pose(0,0);
}
// The server adds <break time="…" /> tags between driver sentences; if the alignment returns their characters, they are silent.
export function tagged(chars) {
  let open = false;
  return chars.map(c => { if (c === "<") open = true; const inside = open; if (c === ">") open = false; return inside; });
}
export function animate(audio, alignment, text) {
  const row = emotion(text);
  const starts = alignment?.character_start_times_seconds || [];
  const ends = alignment?.character_end_times_seconds || [];
  const chars = alignment?.characters || [];
  const silent = tagged(chars);
  let i = 0;
  function tick() {
    const t = audio.currentTime;
    while (i+1 < starts.length && starts[i+1] <= t) i++;
    const speaking = !audio.paused && t >= starts[i] && t < ends[i] && !silent[i];
    pose(row, speaking ? mouth(chars,i) : 0);
    if (!audio.ended) frame = requestAnimationFrame(tick);
  }
  tick();
}
