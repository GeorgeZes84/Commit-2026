// Animated driver: a talking loop of Kostas at the wheel, rendered once with HeyGen Avatar 6 in
// ElevenLabs from the driver's part of /img/ride.jpg and the driver voice. The video sits exactly
// over that part of the painting and fades in while a driver line is spoken (ElevenLabs or
// browser voice), then fades back to the still painting when he goes quiet.
const video = document.getElementById("driverVideo");

export function talk() {
  if (!video) return;
  // The first frame matches the still painting, so starting at 0 makes the fade-in seamless.
  video.currentTime = 0;
  video.classList.add("talking");
  video.play().catch(() => {});
}

export function hush() {
  if (!video) return;
  video.classList.remove("talking");
  video.pause();
}
