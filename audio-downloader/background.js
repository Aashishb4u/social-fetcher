import { isAudio } from "./audio.js";

// One storage key per file ("<tabId> <url>"), so parallel requests never overwrite each other.
const tabKeys = async (tabId) =>
  Object.keys(await chrome.storage.session.get(null)).filter((key) => key.startsWith(`${tabId} `));

const clearTab = async (tabId) => chrome.storage.session.remove(await tabKeys(tabId));

chrome.webRequest.onBeforeRequest.addListener(
  ({ tabId }) => void clearTab(tabId),
  { urls: ["<all_urls>"], types: ["main_frame"] },
);
chrome.tabs.onRemoved.addListener(clearTab);

chrome.webRequest.onResponseStarted.addListener(
  async ({ tabId, frameId, url, statusCode, responseHeaders }) => {
    const header = (name) => responseHeaders.find((h) => h.name.toLowerCase() === name)?.value;
    if (tabId < 0 || ![200, 206].includes(statusCode) || !isAudio(url, header("content-type"))) return;

    // Partial responses carry the full size after the slash: "bytes 0-99/5000".
    const size = Number(header("content-range")?.split("/")[1] ?? header("content-length")) || 0;
    await chrome.storage.session.set({ [`${tabId} ${url}`]: { size, frameId } });
    const text = String((await tabKeys(tabId)).length);
    // The tab may have closed meanwhile.
    chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"],
);
