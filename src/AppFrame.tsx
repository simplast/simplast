import { Outlet } from "react-router-dom";

export default function AppFrame() {
  return (
    <div className="app-shell">
      <Outlet />
    </div>
  );
}
