import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
const base = "http://127.0.0.1:41867";
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 900 },
  });
  page.setDefaultTimeout(5000);
  const network: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).origin !== base) network.push(r.url());
  });
  page.on("response", (r) => {
    if (r.status() >= 400) console.log(r.url(), r.status());
  });
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === base
      ? route.continue()
      : route.abort(),
  );
  mkdirSync(".runtime/shots", { recursive: true });
  const snap = async (name: string) => {
    await page.screenshot({
      path: ".runtime/shots/" + name + ".png",
      fullPage: true,
    });
  };
  const link = (name: string) =>
    page.getByRole("link", { name, exact: true }).click();
  await page.goto(base);
  await snap("home");
  await page.getByRole("button", { name: "예제 경기 가져오기" }).click();
  console.log(
    page.url(),
    (await page.locator("body").innerText()).slice(0, 350),
  );
  await page.getByText(/380개 항목 일치/).waitFor();
  const validation = new URL(page.url()).pathname;
  await snap("comparison");
  await page.locator("summary").first().click();
  assert.equal(await page.locator("details tbody tr").count(), 380);
  await link("타격 기록");
  const row = page.getByRole("row").filter({ hasText: "Shohei Ohtani" });
  assert.deepEqual((await row.locator("td").allTextContents()).slice(0, 6), [
    "5",
    "5",
    "2",
    "0",
    "0",
    ".400",
  ]);
  await snap("batting");
  await row.getByText("#19").click();
  assert.match(page.url(), /play\/19$/);
  await link("다음 →");
  assert.match(await page.locator(".headline h2").innerText(), /도루/);
  assert.doesNotMatch(
    await page.locator(".headline h2").innerText(),
    /Freeman/,
  );
  assert.match(
    await page.locator(".state").last().innerText(),
    /2루\s+Shohei Ohtani/,
  );
  await link("타격 기록으로");
  await row.getByText("#68").click();
  assert.match(page.url(), /play\/68$/);
  await page.reload();
  assert.deepEqual(await page.locator(".state h2").allTextContents(), [
    "4 : 2",
    "5 : 2",
  ]);
  assert.match(
    await page.locator(".state").last().innerText(),
    /Shohei Ohtani/,
  );
  await snap("play");
  await page.setViewportSize({ width: 390, height: 844 });
  for (const tab of ["경기 재생", "타격 기록", "기록 대조"]) {
    if (tab !== "경기 재생") await link(tab);
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.ok(
      await page
        .locator(".board .scroll")
        .evaluate((e) => e.scrollWidth <= e.clientWidth),
    );
    if (tab === "경기 재생") await snap("mobile");
  }
  await page.getByRole("button", { name: "다시 가져오기" }).click();
  assert.equal(new URL(page.url()).pathname, validation);
  await page.getByText(/기존 봉인본 재사용/).waitFor();
  assert.deepEqual(network, []);
  for (const path of [
    validation.replace("/1/", "/999999/"),
    validation.replace("seoul-2024", "unapproved"),
    validation.replace("validation", "play/84"),
  ])
    assert.equal((await page.request.get(base + path)).status(), 404);
  assert.equal(
    (
      await page.request.post(base + "/import/seoul", { data: "fake" })
    ).status(),
    403,
  );
  console.log(
    "PASS • desktop + mobile • identical revision • outside requests",
    network.length,
  );
} finally {
  await browser.close();
}
