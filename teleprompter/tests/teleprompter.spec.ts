import { expect, test, type Page } from "@playwright/test";

const SCRIPT = Array.from({ length: 12 }, (_, p) =>
  `Paragraph ${p + 1} opens here. This is its second sentence, a little longer than the first. And here it ends.`,
).join("\n\n");

const editor = (page: Page) => page.getByLabel("Script", { exact: true });
const screen = (page: Page) => page.getByRole("region", { name: "Script" });
const scrollTop = (page: Page) => screen(page).evaluate((el) => el.scrollTop);
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

/** The sentence whose first line is nearest above the reading line. */
const reading = (page: Page) => screen(page).evaluate((el) => {
  const spans = [...el.querySelectorAll<HTMLElement>("[data-sentence]")];
  return spans.findLastIndex((s) => s.offsetTop - spans[0].offsetTop <= el.scrollTop + 1);
});

async function setSlider(page: Page, name: string, value: number) {
  await page.getByRole("slider", { name }).fill(String(value));
}

async function start(page: Page, script = SCRIPT) {
  await page.goto("/");
  await editor(page).fill(script);
  await button(page, "Start teleprompter").click();
  await expect(screen(page)).toBeVisible();
}

async function pause(page: Page) {
  await page.keyboard.press("Shift"); // any key brings hidden controls back
  await button(page, "Pause").click();
  await expect(button(page, "Play")).toBeVisible();
}

/** Still for longer than the pause that follows scrolling by hand. */
async function expectStill(page: Page) {
  const before = await scrollTop(page);
  await page.waitForTimeout(900);
  expect(await scrollTop(page)).toBe(before);
}

test("enter, edit and keep a script", async ({ page }) => {
  await page.goto("/");
  await expect(button(page, "Start teleprompter")).toBeDisabled();
  await editor(page).fill("One two three.");
  await expect(page.getByText("3 words", { exact: true })).toBeVisible();
  await editor(page).press("End");
  await editor(page).pressSequentially(" Four.");
  await expect(page.getByText("4 words", { exact: true })).toBeVisible();
  await page.reload();
  await expect(editor(page)).toHaveValue("One two three. Four.");
});

test("speed and duration drive each other", async ({ page }) => {
  await page.goto("/");
  await editor(page).fill(Array(300).fill("word").join(" "));
  await setSlider(page, "Speed", 150);
  await expect(page.getByLabel("Minutes")).toHaveValue("2");
  await page.getByLabel("Minutes").fill("3");
  await page.getByLabel("Seconds").fill("20");
  await page.getByLabel("Seconds").press("Enter");
  await expect(page.getByRole("slider", { name: "Speed" })).toHaveValue("90");
  await page.getByLabel("Minutes").fill("59");
  await page.getByLabel("Minutes").press("Enter");
  await expect(page.getByText("This script can run from 1:00 to 7:30.")).toBeVisible();
  await expect(page.getByRole("slider", { name: "Speed" })).toHaveValue("40");
});

test("preview plays and pauses on the main screen", async ({ page }) => {
  await page.goto("/");
  await editor(page).fill(SCRIPT);
  const top = () => page.getByRole("region", { name: "Preview" }).evaluate((el) => el.scrollTop);
  await button(page, "Play preview").click();
  await expect.poll(top).toBeGreaterThan(10);
  await button(page, "Pause preview").click();
  const at = await top();
  await page.waitForTimeout(400);
  expect(await top()).toBe(at);
});

test("scrolls at the chosen speed, on black, and pauses", async ({ page }) => {
  await start(page);
  await expect(page.locator(".stage")).toHaveCSS("background-color", "rgb(0, 0, 0)");
  const run = () => screen(page).evaluate(async (el) => {
    const [t0, y0] = [performance.now(), el.scrollTop];
    await new Promise((r) => setTimeout(r, 1500));
    return (el.scrollTop - y0) / ((performance.now() - t0) / 1000);
  });
  const range = await screen(page).evaluate((el) => el.scrollHeight - el.clientHeight);
  const words = SCRIPT.split(/\s+/).length;
  await setSlider(page, "Speed", 100);
  const slow = await run();
  await setSlider(page, "Speed", 200);
  const fast = await run();
  expect(slow / (range / ((words / 100) * 60))).toBeCloseTo(1, 0.7);
  expect(fast / slow).toBeCloseTo(2, 0.5);
  await pause(page);
  await expectStill(page);
});

test("scroll by hand while paused, then resume from there", async ({ page, isMobile }) => {
  await start(page);
  await pause(page);
  await page.getByRole("slider", { name: "Position in script" }).fill("0.5");
  const middle = await scrollTop(page);
  const scroll = async (dy: number) => {
    if (!isMobile) { await page.mouse.move(400, 200); return page.mouse.wheel(0, dy); }
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.synthesizeScrollGesture", { x: 200, y: 250, yDistance: -dy, gestureSourceType: "touch", speed: 1500 });
  };
  await scroll(-400);
  await expect.poll(() => scrollTop(page)).toBeLessThan(middle - 200);
  await expectStill(page); // reading back does not restart playback
  const back = await scrollTop(page);
  await scroll(700);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(back + 300);
  await page.waitForTimeout(900);
  const chosen = await scrollTop(page);
  await button(page, "Play").click();
  await page.waitForTimeout(500);
  const after = await scrollTop(page);
  expect(after).toBeGreaterThan(chosen);
  expect(after).toBeLessThan(chosen + 150);
});

test("scroll by hand while playing: waits, then carries on from there", async ({ page, isMobile }) => {
  test.skip(isMobile, "wheel input");
  await start(page);
  await page.mouse.move(400, 200);
  await page.mouse.wheel(0, 900);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(850);
  const chosen = await scrollTop(page);
  await page.waitForTimeout(1500);
  expect(await scrollTop(page)).toBeGreaterThan(chosen + 5);
  expect(await scrollTop(page)).toBeLessThan(chosen + 250);
  await expect(button(page, "Pause")).toBeVisible();
});

test("jump by sentence, with buttons and keys", async ({ page }) => {
  await start(page);
  await pause(page);
  await page.getByRole("slider", { name: "Position in script" }).fill("0");
  for (let i = 0; i < 4; i++) await button(page, "Next sentence").click(); // fast presses all count
  await page.waitForTimeout(1200);
  const there = await scrollTop(page);
  expect(await reading(page)).toBeGreaterThanOrEqual(4);
  await button(page, "Previous sentence").click();
  await expect.poll(() => scrollTop(page)).toBeLessThan(there);
  await page.waitForTimeout(900);
  const before = await scrollTop(page);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(before);
  await page.keyboard.press("Space");
  await expect(button(page, "Pause")).toBeVisible();
});

test("text size and window changes keep the same words on the reading line", async ({ page, isMobile }) => {
  await start(page);
  await pause(page);
  await page.getByRole("slider", { name: "Position in script" }).fill("0.6");
  const before = await reading(page);
  for (const size of [120, 30, 60]) {
    await setSlider(page, "Text size", size);
    await expect(page.locator(".script")).toHaveCSS("font-size", `${size}px`);
    await page.waitForTimeout(100);
    expect(Math.abs((await reading(page)) - before)).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize(isMobile ? { width: 840, height: 400 } : { width: 700, height: 900 });
  await page.waitForTimeout(200);
  expect(Math.abs((await reading(page)) - before)).toBeLessThanOrEqual(1);
});

test("mirror and reverse flip the text, not the controls", async ({ page }) => {
  await start(page);
  const stage = page.locator(".stage");
  await page.getByRole("switch", { name: "Mirror" }).check();
  await expect(stage).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
  await page.getByRole("switch", { name: "Reverse" }).check();
  await expect(stage).toHaveCSS("transform", "matrix(-1, 0, 0, -1, 0, 0)");
  await expect(page.locator(".bar")).toHaveCSS("transform", "none");
  const y = await scrollTop(page);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(y); // still scrolls
  await page.getByRole("switch", { name: "Mirror" }).uncheck();
  await expect(stage).toHaveCSS("transform", "matrix(1, 0, 0, -1, 0, 0)");
});

test("switching views keeps the script, settings and place", async ({ page }) => {
  await start(page);
  await pause(page);
  await page.getByRole("slider", { name: "Position in script" }).fill("0.5");
  await setSlider(page, "Speed", 90);
  const place = await reading(page);
  await button(page, "Edit script").click();
  await expect(editor(page)).toHaveValue(SCRIPT);
  await expect(page.getByRole("slider", { name: "Speed" })).toHaveValue("90");
  await button(page, "Resume teleprompter").click();
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(100);
  expect(Math.abs((await reading(page)) - place)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await button(page, "Start from top").click();
  await page.waitForTimeout(200);
  expect(await scrollTop(page)).toBeLessThan(60);
});

test("stops at the end with the last line on the reading line, then replays", async ({ page }) => {
  await start(page);
  await page.getByRole("slider", { name: "Position in script" }).fill("0.998");
  await expect(button(page, "Play")).toBeVisible({ timeout: 8000 });
  const gap = await screen(page).evaluate((el) => {
    const last = [...el.querySelectorAll("[data-sentence]")].at(-1)!.getClientRects();
    const box = last[last.length - 1];
    return Math.abs((box.top + box.bottom) / 2 - el.clientHeight * 0.34);
  });
  expect(gap).toBeLessThan(12);
  await button(page, "Play").click();
  await expect.poll(() => scrollTop(page)).toBeLessThan(200);
});

test("controls hide while reading and return on tap or move", async ({ page, isMobile }) => {
  await start(page);
  const bar = page.locator(".bar");
  await expect(bar).toBeHidden({ timeout: 5000 });
  if (isMobile) await page.touchscreen.tap(200, 200);
  else await page.mouse.move(300, 300);
  await expect(bar).toBeVisible();
});

for (const [width, height] of [[320, 640], [390, 844], [768, 1024], [844, 390], [1024, 768], [1440, 900]]) {
  test(`fits ${width}x${height}`, async ({ page, isMobile }) => {
    test.skip(isMobile, "sizes are set here");
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await editor(page).fill(SCRIPT);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    await expect(button(page, "Start teleprompter")).toBeVisible();
    await button(page, "Start teleprompter").click();
    expect(await overflow()).toBeLessThanOrEqual(0);
    const spill = await page.locator(".bar").evaluate((bar) =>
      [...bar.querySelectorAll("button, input, label, output, time")]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1; }).length);
    expect(spill).toBe(0);
    // The reading line stays clear of the controls.
    const barTop = await page.locator(".bar").evaluate((el) => el.getBoundingClientRect().top);
    expect(barTop).toBeGreaterThan(height * 0.34 + 20);
  });
}
