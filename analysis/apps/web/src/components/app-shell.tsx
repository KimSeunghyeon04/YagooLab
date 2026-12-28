import { useEffect, useRef, useState, type PropsWithChildren } from "react";
import { Link, useLocation } from "react-router-dom";
import { playerRoleForPath } from "../analysis/player-analysis-navigation";
import { activeLeague, leagues } from "../league";
const analysisGroups = [
  { label: "선수", items: [{ to: "/analysis/players", label: "선수 분석", end: false }] },
  {
    label: "리그·경기",
    items: [
      { to: "/analysis/statistics", label: "선수·팀 성적", end: false },
      { to: "/analysis/baserunning", label: "주루와 추가 진루", end: false },
      { to: "/analysis/park-environment", label: "구장 득점 환경", end: false },
      { to: "/replay", label: "경기 재생", end: false },
    ],
  },
  {
    label: "분석 관리",
    items: [
      { to: "/analysis/coverage", label: "분석 자료 품질", end: false },
      { to: "/analysis/models", label: "분석 모델 관리", end: false },
    ],
  },
];

export function AppShell({ children }: PropsWithChildren): React.JSX.Element {
  const location = useLocation();
  const workspace = "analysis";
  const params = new URLSearchParams(location.search);
  const playerRole = playerRoleForPath(location.pathname, params);
  const playerDestination =
    location.pathname === "/analysis/players" || location.pathname === "/analysis"
      ? location.pathname + location.search
      : "/analysis/players";
  const groups = activeLeague.recordsOnly
    ? [
        { label: "선수", items: [{ to: "/analysis/players", label: "선수 분석", end: false }] },
        {
          label: "리그·경기",
          items: [
            { to: "/analysis/statistics", label: "선수·팀 성적", end: false },
            ...(activeLeague.observations
              ? [{ to: "/analysis/observations", label: "기대득점", end: false }]
              : []),
          ],
        },
      ]
    : [...analysisGroups];
  if (activeLeague.partial.length)
    groups.push({
      label: "부분 기록",
      items: [{ to: "/analysis/published", label: "경기별 제공 기록", end: false }],
    });
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const main = useRef<HTMLElement>(null);
  const previousPath = useRef(location.pathname);
  useEffect(() => {
    setMenuOpen(false);
    if (previousPath.current !== location.pathname) {
      previousPath.current = location.pathname;
      document.documentElement.scrollTop = 0;
    }
  }, [location.pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    function closeOutside(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !navigation.current?.contains(event.target) &&
        !menuButton.current?.contains(event.target)
      )
        setMenuOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [menuOpen]);

  return (
    <div
      className="app-shell"
      data-workspace={workspace}
      onKeyDown={(event) => {
        if (event.key === "Escape" && menuOpen) {
          event.preventDefault();
          setMenuOpen(false);
          menuButton.current?.focus();
        }
      }}
    >
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          setMenuOpen(false);
          main.current?.focus({ preventScroll: true });
          document.documentElement.scrollTop = 0;
        }}
      >
        본문으로 건너뛰기
      </a>
      <header className="topbar">
        <Link className="brand-name" to="/" aria-label="Yagoo Lab 홈">
          <svg className="brand-mark" viewBox="0 0 28 28" fill="none" aria-hidden="true">
            <path d="M4 4h20v13L14 25 4 17Z" stroke="currentColor" strokeWidth="1.5" />
            <path d="M9 10h10M9 15h6" stroke="currentColor" strokeWidth="1.5" />
          </svg>
          <strong>Yagoo Lab</strong>
        </Link>

        <div className="topbar-actions">
          {leagues.length > 1 ? (
            <label className="league-switch">
              리그
              <select
                aria-label="분석 리그"
                value={activeLeague.key}
                onChange={(event) =>
                  window.location.assign("/l/" + event.currentTarget.value + "/analysis/players")
                }
              >
                {leagues.map((l) => (
                  <option key={l.key} value={l.key}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="environment-label">{activeLeague.label}</span>
          )}
          <button
            ref={menuButton}
            type="button"
            className="mobile-menu-button"
            aria-expanded={menuOpen}
            aria-controls="primary-navigation"
            onClick={() => setMenuOpen((current) => !current)}
          >
            메뉴
          </button>
        </div>
      </header>
      <div className="body-grid">
        <nav
          ref={navigation}
          id="primary-navigation"
          className={menuOpen ? "sidebar open" : "sidebar"}
          aria-label="주 메뉴"
          onBlur={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget) &&
              event.relatedTarget !== menuButton.current
            )
              setMenuOpen(false);
          }}
        >
          {groups.map((group) => (
            <div className="navigation-group" key={group.label}>
              <h2 className="sidebar-section-label">{group.label}</h2>
              {group.items.map((item) => {
                const active =
                  (item.to === "/analysis/players" &&
                    (playerRole !== null || location.pathname === "/analysis")) ||
                  location.pathname === item.to ||
                  (!item.end && location.pathname.startsWith(item.to + "/"));
                return (
                  <Link
                    key={item.to}
                    to={item.to === "/analysis/players" ? playerDestination : item.to}
                    aria-current={active ? "page" : undefined}
                    className={active ? "nav-link active" : "nav-link"}
                    onClick={(event) => {
                      if (
                        menuOpen &&
                        !event.ctrlKey &&
                        !event.metaKey &&
                        !event.shiftKey &&
                        !event.altKey &&
                        event.button === 0
                      ) {
                        setMenuOpen(false);
                        main.current?.focus({ preventScroll: true });
                      }
                    }}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        <main ref={main} id="main-content" className="main-content" tabIndex={-1}>
          {activeLeague.recordsOnly && !activeLeague.observations && (
            <p className="analysis-caption">
              이 리그는 선수·팀 기본 기록과 경기별 성적을 제공합니다.
            </p>
          )}
          {activeLeague.observations && (
            <p className="analysis-caption">
              {activeLeague.observations
                .map((x) => x.season + "년 정규시즌 " + x.games.toLocaleString("ko-KR") + "경기")
                .join(" · ")}{" "}
              기준입니다. 경기별 날짜를 누르면 플레이 기록을 볼 수 있습니다. 투구 추적과 모델 지표는
              제공하지 않습니다.
            </p>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
