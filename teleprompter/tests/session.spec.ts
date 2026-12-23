import { expect, test, type Browser, type Page } from "@playwright/test";
import { renderSVG } from "uqr";
import { WebSocket } from "ws";

const SCRIPT = Array.from({ length: 14 }, (_, p) =>
  `Paragraph ${p + 1} opens here. This is its second sentence, a little longer than the first. And here it ends.`,
).join("\n\n");

const LAPTOP = { viewport: { width: 1280, height: 800 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const editor = (page: Page) => page.getByLabel("Script", { exact: true });
const slider = (page: Page, name: string) => page.getByRole("slider", { name });
const position = (page: Page) => slider(page, "Position in script");
const wake = (page: Page) => page.keyboard.press("Shift");

/** Sentences read so far, with the fraction of the current one: comparable between any two screens. */
const place = (page: Page) => page.getByRole("region", { name: "Script" }).evaluate((el) => {
  const spans = [...el.querySelectorAll<HTMLElement>("[data-sentence]")];
  const tops = spans.map((s) => s.offsetTop - spans[0].offsetTop);
  const i = tops.findLastIndex((top) => top <= el.scrollTop + 0.5);
  const end = tops[i + 1] ?? el.scrollHeight - el.clientHeight + 1;
  return i + Math.min(1, (el.scrollTop - tops[i]) / (end - tops[i]));
});
/** How many lines apart two screens are. One line is the finest that different layouts can agree on. */
async function linesApart(a: Page, b: Page) {
  const from = await place(a);
  return b.getByRole("region", { name: "Script" }).evaluate((el, at) => {
    const spans = [...el.querySelectorAll<HTMLElement>("[data-sentence]")];
    const tops = [...spans.map((s) => s.offsetTop - spans[0].offsetTop), el.scrollHeight - el.clientHeight + 1];
    const i = Math.min(Math.floor(at), spans.length - 1);
    const expected = tops[i] + (tops[i + 1] - tops[i]) * (at - i);
    return Math.abs(expected - el.scrollTop) / parseFloat(getComputedStyle(spans[0]).lineHeight);
  }, from);
}
const together = (a: Page, b: Page, lines = 1.1) => expect.poll(() => linesApart(a, b)).toBeLessThan(lines);

const device = async (browser: Browser, options: object) => {
  const page = await (await browser.newContext(options)).newPage();
  await page.goto("/");
  return page;
};
const codeOn = async (page: Page) =>
  (await page.getByLabel(/^Session code/).first().textContent({ timeout: 5000 }))!.replace(/\s/g, "");

async function join(page: Page, code: string) {
  await page.getByLabel("Join with a code").fill(code.toLowerCase());
  await button(page, "Join").click();
}

/** `host` shows the script; `remote` has joined it. Both are paused halfway unless `play`. */
async function pair(browser: Browser, hostOptions: object = LAPTOP, remoteOptions: object = PHONE, play = false) {
  const [host, remote] = await Promise.all([device(browser, hostOptions), device(browser, remoteOptions)]);
  await editor(host).fill(SCRIPT);
  await button(host, "Start teleprompter").click();
  const code = await codeOn(host);
  await join(remote, code);
  await expect(button(remote, "Pause")).toBeVisible();
  if (!play) {
    await button(remote, "Pause").click();
    await position(remote).fill("0.5");
    await together(host, remote);
  }
  return { host, remote, code };
}

test.beforeEach(({ isMobile }) => { test.skip(isMobile, "these tests open their own phone"); });

for (const [name, hostOptions, remoteOptions] of [
  ["phone controls laptop", LAPTOP, PHONE], ["laptop controls phone", PHONE, LAPTOP],
] as const) {
  test(name, async ({ browser }) => {
    const { host, remote } = await pair(browser, hostOptions, remoteOptions);
    await expect(button(host, "Play")).toBeAttached();

    await button(remote, "Play").click();
    await expect(button(host, "Pause")).toBeAttached();
    const before = await place(host);
    await host.waitForTimeout(1500);
    expect(await place(host)).toBeGreaterThan(before);
    await together(host, remote);
    await button(remote, "Pause").click();
    await expect(button(host, "Play")).toBeAttached();
    await together(host, remote); // both stop on the same words

    await slider(remote, "Speed").fill("200");
    await slider(remote, "Text size").fill("60");
    await expect(slider(host, "Speed")).toHaveValue("200");
    await expect(host.locator(".script")).toHaveCSS("font-size", "60px");
    await expect(remote.locator(".script")).toHaveCSS("font-size", "28px"); // a remote keeps its own layout
    await remote.getByRole("switch", { name: "Mirror" }).check();
    await remote.getByRole("switch", { name: "Reverse" }).check();
    await expect(host.locator(".stage")).toHaveCSS("transform", "matrix(-1, 0, 0, -1, 0, 0)");
    await expect(remote.locator(".stage")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");

    // And the other way round.
    await wake(host);
    await slider(host, "Speed").fill("90");
    await expect(slider(remote, "Speed")).toHaveValue("90");
    await position(host).fill("0.2");
    await together(host, remote);
    await button(host, "Play").click();
    await expect(button(remote, "Pause")).toBeVisible();
  });
}

test("moving by hand on the remote while playing: the screen follows, then carries on", async ({ browser }) => {
  const { host, remote } = await pair(browser, LAPTOP, LAPTOP, true);
  const start = await place(host);
  await remote.mouse.move(600, 200);
  for (let i = 0; i < 10; i++) { await remote.mouse.wheel(0, 90); await remote.waitForTimeout(40); }
  await expect.poll(() => place(host)).toBeGreaterThan(start + 5);
  await together(host, remote);
  const there = await place(host);
  await host.waitForTimeout(2000);
  expect(await place(host)).toBeGreaterThan(there); // still playing, from there
  expect(await place(host)).toBeLessThan(there + 4);
  await together(host, remote);
  // Back up again, by sentence.
  await button(remote, "Pause").click();
  await remote.waitForTimeout(300);
  const paused = await place(host);
  for (let i = 0; i < 3; i++) await button(remote, "Previous sentence").click();
  await expect.poll(() => place(host)).toBeLessThan(paused - 1);
  await remote.waitForTimeout(900);
  await together(host, remote);
});

test("following is smooth: neither screen ever jumps back while playing", async ({ browser }) => {
  const { host, remote } = await pair(browser, LAPTOP, PHONE, true);
  await slider(remote, "Speed").fill("200");
  await remote.waitForTimeout(1500);
  const largestStepBack = (page: Page) => page.getByRole("region", { name: "Script" }).evaluate(async (el) => {
    let [last, worst] = [el.scrollTop, 0];
    for (const end = performance.now() + 3000; performance.now() < end;) {
      await new Promise(requestAnimationFrame);
      worst = Math.max(worst, last - el.scrollTop);
      last = el.scrollTop;
    }
    return worst;
  });
  const [h, r] = await Promise.all([largestStepBack(host), largestStepBack(remote)]);
  expect(h).toBe(0);
  expect(r).toBeLessThanOrEqual(2);
});

test("changes made at the same moment end the same everywhere", async ({ browser }) => {
  const { host, remote, code } = await pair(browser);
  const third = await device(browser, LAPTOP);
  await join(third, code);
  await expect(third.getByText("2 other devices connected")).toBeVisible();
  await wake(host);
  const pages = [host, remote, third];
  await Promise.all(pages.map(async (page, i) => {
    for (let n = 0; n < 12; n++) {
      await slider(page, "Speed").fill(String(100 + i * 40 + n));
      await position(page).fill(String((20 + i * 25 + n) / 100));
    }
  }));
  await host.waitForTimeout(800);
  const speeds = await Promise.all(pages.map((page) => slider(page, "Speed").inputValue()));
  expect(new Set(speeds).size).toBe(1);
  await together(host, remote);
  await together(host, third);
});

test("the script itself is shared, and a guest gets their own back", async ({ browser }) => {
  const [host, guest] = await Promise.all([device(browser, LAPTOP), device(browser, LAPTOP)]);
  await editor(guest).fill("My own notes.");
  await button(host, "Connect device").click();
  await join(guest, await codeOn(host));
  await expect(guest.getByText("Your script will scroll here.")).toBeVisible();
  await editor(host).fill("Written on the laptop. Then more.");
  await expect(guest.getByRole("region", { name: "Script" })).toHaveText("Written on the laptop. Then more.");
  await button(guest, "Edit script").click();
  await editor(guest).fill(SCRIPT);
  await expect(editor(host)).toHaveValue(SCRIPT);
  // Play on the remote opens the script on the device that started the session.
  await button(guest, "Use as remote").click();
  await button(guest, "Play").click();
  await expect(host.getByRole("region", { name: "Script" })).toBeVisible();
  await expect(button(host, "Pause")).toBeAttached();
  await button(guest, "Leave").click();
  await expect(editor(guest)).toHaveValue("My own notes.");
  await guest.reload();
  await expect(editor(guest)).toHaveValue("My own notes.");
  await wake(host);
  await expect(host.getByText("No other device yet")).toBeVisible();
});

test("a screen that loses its connection keeps going, and the remote catches up", async ({ browser }) => {
  const { host, remote } = await pair(browser, LAPTOP, PHONE, true);
  await host.context().setOffline(true);
  await wake(host);
  await expect(host.getByText("Reconnecting…")).toBeVisible();
  const before = await place(host);
  await host.waitForTimeout(1500);
  const during = await place(host);
  expect(during).toBeGreaterThan(before);
  await slider(host, "Text size").fill("80");
  await host.context().setOffline(false);
  await wake(host);
  await expect(host.getByText("1 other device connected")).toBeVisible();
  await expect(slider(remote, "Text size")).toHaveValue("80");
  expect(await place(host)).toBeGreaterThanOrEqual(during - 0.05); // the reader never loses their place
  await together(host, remote);
});

test("a remote that loses its connection is disabled, then takes the session as it now is", async ({ browser }) => {
  const { host, remote } = await pair(browser);
  await remote.context().setOffline(true);
  await expect(remote.getByText("Reconnecting…")).toBeVisible();
  await expect(remote.locator(".transport")).toHaveAttribute("inert", "");
  await wake(host);
  await position(host).fill("0.8");
  await slider(host, "Speed").fill("111");
  await remote.context().setOffline(false);
  await expect(slider(remote, "Speed")).toHaveValue("111");
  await together(host, remote);
  await button(remote, "Play").click();
  await expect(button(host, "Pause")).toBeAttached();
});

test("a refresh comes back to the session, on either device", async ({ browser }) => {
  const { host, remote } = await pair(browser);
  await remote.reload();
  await together(host, remote);
  await host.reload();
  await expect(host.getByLabel(/^Session code/)).toBeVisible();
  await button(remote, "Play").click();
  await expect(host.getByRole("region", { name: "Script" })).toBeVisible();
  await together(host, remote);
  expect(await place(host)).toBeGreaterThan(15); // not from the top
});

test("a wrong code is explained, and foreign pages are refused", async ({ page, baseURL }) => {
  await page.goto("/");
  await join(page, "AAAAAA");
  await expect(page.getByText("No session has that code. Check it and try again.")).toBeVisible();
  const url = `${baseURL!.replace("http", "ws")}/sync`;
  const outcome = (origin: string) => new Promise((resolve) => {
    const ws = new WebSocket(url, { origin });
    ws.on("open", () => { ws.close(); resolve("open"); });
    ws.on("error", () => resolve("refused"));
  });
  expect(await outcome("https://elsewhere.example")).toBe("refused");
  expect(await outcome(baseURL!)).toBe("open");
});

test("wrong codes are limited per visitor, also behind a proxy", async ({ baseURL }) => {
  const tryCode = (address: string) => new Promise((resolve) => {
    const ws = new WebSocket(`${baseURL!.replace("http", "ws")}/sync`, { origin: baseURL, headers: { "x-forwarded-for": address } });
    ws.on("open", () => ws.send(JSON.stringify({ t: "join", role: "remote", code: "AAAAAA" })));
    ws.on("message", (data) => { ws.close(); resolve(JSON.parse(String(data)).reason); });
  });
  for (let i = 0; i < 20; i++) expect(await tryCode("203.0.113.1")).toBe("unknown");
  expect(await tryCode("203.0.113.1")).toBe("busy");
  expect(await tryCode("203.0.113.2")).toBe("unknown");
});

test("scanning the QR code joins with nothing to type, beside a device that typed the code", async ({ browser }) => {
  const host = await device(browser, LAPTOP);
  await editor(host).fill(SCRIPT);
  await button(host, "Start teleprompter").click();
  await button(host, "Connect device").click();
  const dialog = host.getByRole("dialog", { name: "Connect device" });
  const code = await codeOn(host);
  const origin = (await dialog.locator("b").textContent())!;
  const picture = `data:image/svg+xml,${encodeURIComponent(renderSVG(`${origin}/#join=${code}`, { border: 4 }))}`;
  await expect(dialog.getByRole("img")).toHaveAttribute("src", picture);

  const phone = await (await browser.newContext(PHONE)).newPage();
  await phone.goto(`/#join=${code}`);
  await expect(button(phone, "Pause")).toBeVisible(); // already the remote
  await expect(phone).not.toHaveURL(/join/);
  await expect(dialog).toBeHidden(); // closes by itself

  const second = await device(browser, LAPTOP);
  await join(second, code);
  await expect(phone.getByText("2 other devices connected")).toBeVisible();
  await button(phone, "Pause").click();
  await expect(button(second, "Play")).toBeVisible();
  await position(second).fill("0.5");
  await together(second, host);
  await together(second, phone);

  await phone.reload();
  await expect(phone.getByText("2 other devices connected")).toBeVisible();
});

test("Escape closes the QR code without leaving the teleprompter, and an old link is explained", async ({ browser }) => {
  const host = await device(browser, LAPTOP);
  await editor(host).fill(SCRIPT);
  await button(host, "Start teleprompter").click();
  await button(host, "Connect device").click();
  await expect(host.getByRole("dialog")).toBeVisible();
  await host.keyboard.press("Escape");
  await expect(host.getByRole("dialog")).toBeHidden();
  await expect(host.getByRole("region", { name: "Script" })).toBeVisible();

  const phone = await (await browser.newContext(PHONE)).newPage();
  await phone.goto("/#join=AAAAAA");
  await expect(phone.getByText("No session has that code. Check it and try again.")).toBeVisible();
  await expect(phone).not.toHaveURL(/join/);
  // A link scanned into the tab that is already open works as well.
  await phone.evaluate((code) => { location.hash = `join=${code}`; }, await codeOn(host));
  await expect(button(phone, "Pause")).toBeVisible();
});

test("remote and editor fit small screens", async ({ browser }) => {
  const { host, remote } = await pair(browser);
  for (const [width, height] of [[320, 640], [390, 844], [768, 1024], [844, 390], [1280, 800]]) {
    await remote.setViewportSize({ width, height });
    const spill = await remote.evaluate(() => [...document.querySelectorAll(".bar button, .bar input, .bar label, .bar output, .bar time")]
      .filter((el) => { const r = el.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1; })
      .map((el) => el.outerHTML.slice(0, 80)));
    expect(spill, `${width}x${height}`).toEqual([]);
    expect(await remote.locator(".screen").evaluate((el) => el.clientHeight)).toBeGreaterThan(80);
  }
  // A screen with company has the most buttons; they must still stay clear of the reading line.
  await host.setViewportSize({ width: 320, height: 640 });
  await wake(host);
  await expect(button(host, "Use as remote")).toBeVisible();
  expect(await host.locator(".bar").evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThan(640 * 0.34 + 20);
  await host.setViewportSize(LAPTOP.viewport);
  await button(host, "Edit script").click({ force: true }).catch(async () => { await wake(host); await button(host, "Edit script").click(); });
  for (const width of [320, 390, 768, 1024]) {
    await host.setViewportSize({ width, height: 800 });
    expect(await host.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
});
