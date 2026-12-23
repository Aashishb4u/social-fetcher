import { isAudio, fileName } from "./audio.js";

const list = document.querySelector("#list");
const status = document.querySelector("#status");

// Runs inside the page, so it cannot use anything from this file.
function scanPage() {
  const players = [...document.querySelectorAll("audio, audio source")].map((el) => el.currentSrc || el.src);
  const links = [...document.querySelectorAll("a[href]")].map((el) => el.href);
  return { players, links };
}

// Runs inside the page, so the site sees the same kind of request its own player makes.
// blob: URLs can only be read this way.
async function saveFromPage(url, name) {
  try {
    // "reload": a copy cached by the player may lack the headers that let scripts read it.
    const response = await fetch(url, { cache: "reload" });
    if (!response.ok || response.headers.get("content-type")?.startsWith("text/html")) return false;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    return true;
  } catch {
    return false; // blocked by the site, or a live stream with no file behind it
  }
}

// Resolves when Chrome's own download finishes, rejects when it fails.
async function saveFromBrowser(url) {
  const id = await chrome.downloads.download({ url });
  for (;;) {
    const [item] = await chrome.downloads.search({ id });
    if (!item || item.state === "complete") return;
    if (item.state === "interrupted") throw new Error(`the site refused it (${item.error})`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

async function findAudio(tabId) {
  const found = new Map(); // url -> { size, frameId }
  const prefix = `${tabId} `;
  for (const [key, file] of Object.entries(await chrome.storage.session.get(null))) {
    if (key.startsWith(prefix)) found.set(key.slice(prefix.length), file);
  }
  // Chrome blocks scripts on its own pages (chrome://, Web Store).
  const frames = await chrome.scripting
    .executeScript({ target: { tabId, allFrames: true }, func: scanPage })
    .catch(() => []);
  for (const { frameId, result } of frames) {
    if (!result) continue;
    for (const url of [...result.players, ...result.links.filter((link) => isAudio(link))]) {
      if (/^(https?|blob|data):/.test(url) && !found.has(url)) found.set(url, { size: 0, frameId });
    }
  }
  return found;
}

async function download(tabId, url, frameId) {
  status.textContent = "Downloading…";
  try {
    const [injection] = await chrome.scripting
      .executeScript({
        target: { tabId, frameIds: [frameId] },
        func: saveFromPage,
        args: [url, /^https?:/.test(url) ? fileName(url) : "audio"],
      })
      .catch(() => []); // the frame is gone
    if (!injection?.result) {
      if (url.startsWith("blob:")) throw new Error("this is a live stream, not a file");
      await saveFromBrowser(url);
    }
    status.textContent = "Downloaded.";
  } catch (error) {
    status.textContent = `Could not download: ${error.message}`;
  }
}

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const found = await findAudio(tab.id);

for (const [url, { size, frameId }] of found) {
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = fileName(url);
  name.title = url.slice(0, 300);

  const sizeLabel = document.createElement("span");
  sizeLabel.className = "size";
  if (size) sizeLabel.textContent = `${(size / 1e6).toFixed(1)} MB`;

  const button = document.createElement("button");
  button.textContent = "Download";
  button.setAttribute("aria-label", `Download ${name.textContent}`);
  button.onclick = () => download(tab.id, url, frameId);

  const row = document.createElement("li");
  row.append(name, sizeLabel, button);
  list.append(row);
}
status.textContent = found.size ? "" : "No audio found. Play the audio, then open this again.";
