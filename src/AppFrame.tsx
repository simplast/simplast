import { NavLink, Outlet } from "react-router-dom";

export default function AppFrame() {
  return (
    <div className="app-shell">
      <header className="topbar">
        <NavLink to="/" end className={({ isActive }) => (isActive ? "active" : "")}>
          IFC Worker Preview
        </NavLink>
        <NavLink to="/tiles" className={({ isActive }) => (isActive ? "active" : "")}>
          Tileset Renderer
        </NavLink>
      </header>
      <Outlet />
    </div>
  );
}
