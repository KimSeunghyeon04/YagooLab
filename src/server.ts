import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { connect, init, lookup, publish } from "./store.ts";
import {
  openSeason,
  getSnapshot,
  seasonGame,
  examples,
  gamePath,
} from "./season.ts";
import { catalog, matrix } from "./season-web.ts";
import {
  seasonDataset,
  approved,
  loadSeed,
  dataset,
  game,
} from "./retrosheet.ts";
import { landing, shell, view, esc } from "./web.ts";
const pool = connect();
await init(pool);
const seasonPool = await openSeason();
const season = seasonPool ? await getSnapshot(seasonPool) : null;
let sample: Map<number, string> | undefined;
const port = 41867,
  base = `/games/${dataset}/${game}/`;
const server = createServer(async (req, res) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  function fail(code: number, message: string) {
    res.statusCode = code;
    res.end(shell(`<h2>${esc(message)}</h2><a href="/">예제 목록</a>`));
  }
  try {
    const host = req.headers.host;
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
      return fail(403, "허용되지 않은 주소입니다.");
    const url = new URL(req.url ?? "/", "http://" + host);
    if (req.method === "POST" && url.pathname === "/import/seoul") {
      if (
        req.headers.origin !== "http://" + host ||
        req.headers["transfer-encoding"] ||
        req.headers["content-length"] !== "0" ||
        url.search
      )
        return fail(403, "허용된 예제만 가져올 수 있습니다.");
      let input;
      try {
        input = loadSeed();
      } catch {
        return fail(422, "예제 파일 검증 실패 · 저장하지 않았습니다.");
      }
      const { rev, reused } = await publish(pool, input);
      res.writeHead(303, {
        Location:
          base + rev + "/validation?result=" + (reused ? "same" : "new"),
      });
      return res.end();
    }
    if (req.method !== "GET") return fail(405, "지원하지 않는 요청입니다.");
    if (url.pathname === "/style.css") {
      res.setHeader("Content-Type", "text/css; charset=utf-8");
      return res.end(readFileSync("src/style.css"));
    }
    if (url.pathname === "/favicon.ico") {
      res.statusCode = 204;
      return res.end();
    }
    if (url.pathname === "/") {
      const current = await lookup(pool, dataset, game);
      return res.end(
        landing(current ? base + current.rev + "/validation" : null, !!season),
      );
    }
    if (season && seasonPool) {
      if (url.pathname === "/season") {
        const html = catalog(season, url.searchParams);
        return html
          ? res.end(shell(html))
          : fail(400, "검색 조건을 확인하세요.");
      }
      if (url.pathname === "/season/re24") {
        sample ??= await examples(seasonPool, season);
        return res.end(shell(matrix(season, sample)));
      }
      const match =
        /^\/games\/([a-z0-9-]+)\/([A-Z0-9]{12})\/([1-9]\d{0,7})\/(validation|batting|play\/([1-9]\d{0,4}))$/.exec(
          url.pathname,
        );
      if (match && match[1] === seasonDataset) {
        const m = season.members.find(
          (m) => m.game === match[2] && m.rev === Number(match[3]),
        );
        if (!m || Number(match[5]) > m.rows)
          return fail(404, "확정 목록에 없는 경기 버전 또는 플레이입니다.");
        const r = await seasonGame(seasonPool, m);
        return res.end(
          view(
            r,
            gamePath(m),
            match[5] ? "play" : (match[4] ?? ""),
            Number(match[5]),
            "시즌 대조 완료",
            season,
          ),
        );
      }
    }
    if (url.pathname.startsWith(base)) {
      const match =
        /^([1-9]\d{0,7})\/(validation|batting|play\/([1-9]\d{0,4}))$/.exec(
          url.pathname.slice(base.length),
        );
      if (match) {
        const r = await lookup(pool, dataset, game, Number(match[1]));
        if (
          r &&
          r.g.header.source === "retrosheet" &&
          r.g.header.release === approved &&
          (!match[3] || Number(match[3]) <= r.g.plays.length)
        ) {
          const result = url.searchParams.get("result");
          return res.end(
            view(
              r,
              base + r.rev,
              match[3] ? "play" : (match[2] ?? ""),
              Number(match[3]),
              result === "same"
                ? "기존 봉인본 재사용"
                : result === "new"
                  ? "가져오기 완료"
                  : "대조 완료",
            ),
          );
        }
      }
    }
    fail(404, "해당 기록을 찾을 수 없습니다.");
  } catch (e) {
    console.error(e instanceof Error ? e.message : "failed");
    fail(500, "검증 또는 조회에 실패했습니다.");
  }
});
server.listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}`));
