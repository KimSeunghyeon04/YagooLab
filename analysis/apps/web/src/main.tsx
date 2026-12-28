import { selectLeague, basename } from "./league";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { playerDirectoryOptions } from "./analysis/player-directory";
import { App } from "./app";
import { retryQuery, retryQueryDelay } from "./api/query-retry";
import "./styles.css";

const rootElement = document.querySelector<HTMLDivElement>("#root");
if (rootElement === null) {
  throw new Error("React root element를 찾을 수 없습니다.");
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: retryQuery, retryDelay: retryQueryDelay, staleTime: 2_000 },
    mutations: { retry: 0 },
  },
});

void selectLeague()
  .then(() => {
    if (location.pathname === "/analysis" || location.pathname === "/analysis/players")
      void queryClient.prefetchQuery(playerDirectoryOptions);

    createRoot(rootElement).render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <BrowserRouter basename={basename}>
            <App />
          </BrowserRouter>
        </QueryClientProvider>
      </StrictMode>,
    );
  })
  .catch(() => {
    rootElement.textContent = "리그를 열 수 없습니다. 설정과 서버 상태를 확인하세요.";
    const home = document.createElement("a");
    home.href = "/";
    home.textContent = " 처음으로";
    rootElement.append(home);
  });
