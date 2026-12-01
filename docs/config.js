// Deacon Plate settings shared by everyone who opens the page.
// relayUrl: the address of the Cloudflare Worker that holds the Claude key (see worker/worker.js).
// Leave it blank and the chat falls back to each person's own key, or the built-in brain.
window.DEACON_CONFIG = {
  relayUrl: 'https://deacon-plate.mjfavuzza.workers.dev/',
  // The Google sign-in client ID from Google Cloud (public, not a secret). Blank = guests only.
  googleClientId: '',
};
