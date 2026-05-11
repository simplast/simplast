import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import App from "./App";
import AppFrame from "./AppFrame";
import TilesRoute from "./TilesRoute";
import TilesOfficialRoute from "./TilesOfficialRoute";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route element={<AppFrame />}>
          <Route path="/" element={<TilesRoute />} />
          <Route path="/worker" element={<App />} />
          <Route path="/tiles" element={<TilesRoute />} />
          <Route path="/tiles-official" element={<TilesOfficialRoute />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
