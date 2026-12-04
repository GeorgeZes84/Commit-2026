// Driver cam: a talking-head loop of Kostas, rendered once with HeyGen Avatar 6 in ElevenLabs
// from the portrait and the driver voice. It plays muted while a driver line is spoken
// (ElevenLabs or browser voice) and fades back out when he goes quiet.
const cam = document.getElementById("driverCam");
const video = document.getElementById("driverCamVideo");

export function talk() {
  if (!cam || !video) return;
  cam.classList.add("talking");
  // Start somewhere new in the loop each time so repeated lines don't look identical.
  if (video.duration) video.currentTime = Math.random() * Math.max(0, video.duration - 2);
  video.play().catch(() => {});
}

export function hush() {
  if (!cam || !video) return;
  cam.classList.remove("talking");
  video.pause();
}
