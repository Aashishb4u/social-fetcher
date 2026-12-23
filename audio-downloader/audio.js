const AUDIO_EXTENSION = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|weba|aiff?|amr)$/i;

// `type` is the Content-Type header, or empty when unknown (e.g. a plain link).
export function isAudio(url, type = "") {
  const mime = type.split(";")[0].trim().toLowerCase();
  if (/mpegurl|scpls/.test(mime)) return false; // playlists, not audio data
  if (mime.startsWith("audio/") || mime === "application/ogg") return true;
  if (mime && !/^(application|binary)\/octet-stream$/.test(mime)) return false;
  return URL.canParse(url) && AUDIO_EXTENSION.test(new URL(url).pathname);
}

export function fileName(url) {
  if (!/^https?:/.test(url)) return "Embedded audio";
  const { pathname, hostname } = new URL(url);
  const last = pathname.split("/").filter(Boolean).pop() ?? hostname;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}
