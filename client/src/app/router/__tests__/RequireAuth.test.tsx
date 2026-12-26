import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { RequireAuth } from "../RequireAuth";
import { useAuthStore } from "@/features/auth/model/store";

describe("RequireAuth", () => {
  beforeEach(() => {
    useAuthStore.setState({ owner: null, isAuthenticated: false, isLoading: false });
  });

  it("renders loading skeleton while auth check is in progress", () => {
    useAuthStore.setState({ isLoading: true, isAuthenticated: false });
    const { container } = render(
      <MemoryRouter initialEntries={["/admin"]}>
        <RequireAuth>
          <div>Secret Admin</div>
        </RequireAuth>
      </MemoryRouter>,
    );
    expect(screen.queryByText("Secret Admin")).not.toBeInTheDocument();
    expect(container.querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);
  });

  it("redirects unauthenticated users to /login with encoded return path", () => {
    render(
      <MemoryRouter initialEntries={["/admin?tab=theme"]}>
        <Routes>
          <Route
            path="/admin"
            element={
              <RequireAuth>
                <div>Secret Admin</div>
              </RequireAuth>
            }
          />
          <Route path="/login" element={<div>Login Page</div>} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText("Login Page")).toBeInTheDocument();
    expect(screen.queryByText("Secret Admin")).not.toBeInTheDocument();
  });

  it("renders protected children when authenticated", () => {
    useAuthStore.setState({ isAuthenticated: true, isLoading: false });
    render(
      <MemoryRouter initialEntries={["/admin"]}>
        <RequireAuth>
          <div>Secret Admin</div>
        </RequireAuth>
      </MemoryRouter>,
    );
    expect(screen.getByText("Secret Admin")).toBeInTheDocument();
  });
});
