import { createBrowserRouter } from "react-router";
import { AppLayout } from "./AppLayout";
import { RequireAuth } from "./RequireAuth";
import { lazy, Suspense } from "react";
import { Skeleton } from "@/shared/ui";
// Eagerly bundle HomePage (7KB) to eliminate an extra critical-path chunk waterfall on initial LCP
import HomePage from "@/pages/home/ui/HomePage";

const PostDetailPage = lazy(() => import("@/pages/post-detail/ui/PostDetailPage"));
const PostEditorPage = lazy(() => import("@/pages/post-editor/ui/PostEditorPage"));
const ProfilePage = lazy(() => import("@/pages/profile/ui/ProfilePage"));
const CategoryDetailPage = lazy(() => import("@/pages/category-detail/ui/CategoryDetailPage"));
const LoginPage = lazy(() => import("@/pages/login/ui/LoginPage"));
const AdminPage = lazy(() => import("@/pages/admin/ui/AdminPage"));
const SettingsPage = lazy(() => import("@/pages/settings-profile/ui/SettingsPage"));
const RemotePostDetailPage = lazy(
  () => import("@/pages/remote-post-detail/ui/RemotePostDetailPage"),
);
const OAuthCallbackPage = lazy(() => import("@/pages/oauth-callback/ui/OAuthCallbackPage"));
const NotFoundPage = lazy(() => import("@/pages/not-found/ui/NotFoundPage"));

function PageLoader() {
  return (
    <div className="flex flex-col gap-4 p-4">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-48 w-full" />
      <Skeleton className="h-4 w-96" />
    </div>
  );
}

function withSuspense(Component: React.LazyExoticComponent<() => React.JSX.Element>) {
  return (
    <Suspense fallback={<PageLoader />}>
      <Component />
    </Suspense>
  );
}

function withAuth(Component: React.LazyExoticComponent<() => React.JSX.Element>) {
  return <RequireAuth>{withSuspense(Component)}</RequireAuth>;
}

export const router = createBrowserRouter([
  {
    path: "/",
    element: <AppLayout />,
    children: [
      { index: true, element: <HomePage /> },
      { path: "posts/:slug", element: withSuspense(PostDetailPage) },
      { path: "remote-posts/:id", element: withSuspense(RemotePostDetailPage) },
      { path: "write", element: withAuth(PostEditorPage) },
      { path: "write/:id", element: withAuth(PostEditorPage) },
      { path: "profile", element: withSuspense(ProfilePage) },
      { path: "category/:slug", element: withSuspense(CategoryDetailPage) },
      { path: "login", element: withSuspense(LoginPage) },
      { path: "admin", element: withAuth(AdminPage) },
      { path: "settings", element: withAuth(SettingsPage) },
      { path: "oauth-callback", element: withSuspense(OAuthCallbackPage) },
      { path: "*", element: withSuspense(NotFoundPage) },
    ],
  },
]);
