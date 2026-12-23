import assert from "node:assert";
import { isAudio, fileName } from "./audio.js";

assert(isAudio("https://a.com/stream?id=1", "audio/mpeg"));
assert(isAudio("https://a.com/x.MP3?token=1"));
assert(isAudio("https://a.com/x.wav", "application/octet-stream"));
assert(!isAudio("https://a.com/x.mp3", "text/html; charset=utf-8"));
assert(!isAudio("https://a.com/live.m3u8", "audio/mpegurl"));
assert(!isAudio("https://a.com/page?file=x.mp3"));
assert(!isAudio("not a url"));
assert.equal(fileName("https://a.com/my%20song.mp3?x=1"), "my song.mp3");
assert.equal(fileName("https://a.com/100%.mp3"), "100%.mp3");
assert.equal(fileName("blob:https://a.com/123"), "Embedded audio");
console.log("ok");
