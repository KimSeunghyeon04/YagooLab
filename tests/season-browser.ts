import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
const browser = await chromium.launch();
const base = "http://127.0.0.1:41867";
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 960 } });
  p.setDefaultTimeout(6000);
  mkdirSync(".runtime/shots", { recursive: true });
  const snap = async (name: string) =>
    p.screenshot({ path: ".runtime/shots/" + name + ".png" });
  const link = async (name: string) =>
    p.getByRole("link", { name, exact: true }).click();
  const fits = async () =>
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  const external: string[] = [];
  await p.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  await p.goto(base);
  await link("2024 정규시즌 경기 찾기 →");
  await snap("season");
  await p.selectOption("[name=kind]", "excluded");
  await p.getByRole("button", { name: "찾기" }).click();
  assert.equal(await p.locator("tbody tr").count(), 4);
  await p.selectOption("[name=kind]", "resume");
  await p.getByRole("button", { name: "찾기" }).click();
  assert.equal(await p.locator("tbody tr").count(), 3);
  await link("BOS202406260");
  await p.getByRole("link", { name: /#11 재개/ }).click();
  await p.getByText(/발생일 2024.08.26/).waitFor();
  await link("시즌 RE24");
  assert.equal(await p.locator(".heat").count(), 24);
  assert.equal(await p.locator("#s0 b").innerText(), "0.491");
  await p.getByText(/검산 통과 42,990개 반이닝 · 끝내기 208개 제외/).waitFor();
  for (let key = 0; key < 24; key++) {
    const href = await p.locator("#s" + key + " a").getAttribute("href");
    assert.ok(href?.startsWith("/games/mlb-regular-2024/"));
    const response = await p.request.get(base + href);
    assert.equal(response.status(), 200);
    const body = await response.text();
    assert.ok(
      body.includes('href="/season/re24#s' + key + '"') &&
        body.includes("타석 시작 표본 ·"),
    );
  }
  await snap("matrix");
  await link("2아웃 1루 근거 재생");
  await p.getByText(/타석 시작 표본 ·/).waitFor();
  await link("2아웃 1루 · 기대득점 표로");
  await link("서울 개막전 · 3회 초 오타니의 2루 도루 →");
  assert.match(p.url(), /mlb-regular-2024\/SDN202403200\/1\/play\/20$/);
  assert.match(await p.locator(".success").innerText(), /0.118점/);
  await snap("steal");
  await p.setViewportSize({ width: 390, height: 844 });
  await fits();
  await link("시즌 RE24");
  await fits();
  await snap("matrix-mobile");
  for (const path of [
    "/season",
    "/games/mlb-regular-2024/MIA202403280/1/validation",
    "/games/mlb-regular-2024/TEX202403280/1/play/83",
  ]) {
    const r = await p.goto(base + path);
    assert.equal(r?.status(), 200);
    await fits();
  }
  await p.getByText(/산출 제외 · 끝내기/).waitFor();
  for (const path of [
    "TEX202403280/1/play/84",
    "CHA202404010/1/validation",
    "SDN202403200/2/validation",
  ])
    assert.equal(
      (await p.request.get(base + "/games/mlb-regular-2024/" + path)).status(),
      404,
    );
  assert.deepEqual(external, []);
  console.log("season UI, revision boundaries, mobile passed");
} finally {
  await browser.close();
}
