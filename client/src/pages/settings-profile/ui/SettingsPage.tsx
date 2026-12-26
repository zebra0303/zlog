import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { User, Upload, Trash2, Plus, Save, KeyRound, Eye, Edit3 } from "lucide-react";
import { Button, Input, Textarea, Card, CardContent, DefaultAvatar } from "@/shared/ui";
import { MarkdownToolbar } from "@/shared/ui/MarkdownToolbar";
import { SEOHead } from "@/features/site-settings/ui/SEOHead";
import { useSiteSettingsStore } from "@/features/site-settings/model/store";
import { api, queryClient } from "@/shared/api/client";
import { queryKeys } from "@/shared/api/queryKeys";
import { useAuthStore } from "@/features/auth/model/store";
import { sanitizeHtml } from "@/shared/lib/security/sanitize";
import { parseMarkdown } from "@/shared/lib/markdown/parser";
import { useI18n } from "@/shared/i18n";
import { getErrorMessage } from "@/shared/lib/getErrorMessage";
import { SOCIAL_PLATFORMS } from "@zlog/shared";
import type { ProfileWithStats, UpdateProfileRequest } from "@zlog/shared";

export default function SettingsPage() {
  const { isAuthenticated, isLoading: authLoading } = useAuthStore();
  const { fetchSettings: refreshSiteSettings } = useSiteSettingsStore();
  const navigate = useNavigate();
  const { t } = useI18n();
  const [form, setForm] = useState<UpdateProfileRequest>({});
  const [socialLinks, setSocialLinks] = useState<
    { platform: string; url: string; label: string }[]
  >([]);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  // Use typed message to distinguish success/error color
  const [message, setMessage] = useState<{ text: string; type: "success" | "error" } | null>(null);
  const [currentEmail, setCurrentEmail] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [accountSaving, setAccountSaving] = useState(false);
  const [accountMessage, setAccountMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [aboutPreviewMode, setAboutPreviewMode] = useState(false);
  const [aboutHtml, setAboutHtml] = useState("");
  const [isAboutUploading, setIsAboutUploading] = useState(false);
  const aboutTextareaRef = useRef<HTMLTextAreaElement>(null);
  const aboutToolbarFileRef = useRef<HTMLInputElement>(null);
  const currentPasswordRef = useRef<HTMLInputElement>(null);
  const newPasswordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);

  const uploadAndInsertAboutImage = useCallback(
    async (file: File) => {
      const textarea = aboutTextareaRef.current;
      if (!textarea) return;
      setIsAboutUploading(true);
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const current = form.aboutMe ?? "";
      const placeholder = `![${t("editor_image_uploading")}](uploading)\n`;
      const before = current.slice(0, start);
      const after = current.slice(end);
      setForm((f) => ({ ...f, aboutMe: before + placeholder + after }));
      try {
        const fd = new FormData();
        fd.append("image", file);
        const res = await api.upload<{ url: string; width: number; height: number }>(
          "/upload/image",
          fd,
        );
        const markdown = `![${file.name}](${res.url}?align=center&width=${res.width}&height=${res.height})\n`;
        setForm((f) => ({ ...f, aboutMe: (f.aboutMe ?? "").replace(placeholder, markdown) }));
      } catch {
        setForm((f) => ({ ...f, aboutMe: (f.aboutMe ?? "").replace(placeholder, "") }));
      } finally {
        setIsAboutUploading(false);
      }
    },
    [form.aboutMe, t],
  );

  const handleAboutPaste = useCallback(
    async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = e.clipboardData.items;
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          e.preventDefault();
          const file = item.getAsFile();
          if (file) await uploadAndInsertAboutImage(file);
          return;
        }
      }
    },
    [uploadAndInsertAboutImage],
  );

  const handleAboutDrop = useCallback(
    async (e: React.DragEvent<HTMLTextAreaElement>) => {
      const files = e.dataTransfer.files;
      for (const file of files) {
        if (file.type.startsWith("image/")) {
          e.preventDefault();
          await uploadAndInsertAboutImage(file);
          return;
        }
      }
    },
    [uploadAndInsertAboutImage],
  );

  useEffect(() => {
    // Wait for initial checkAuth() before redirecting to /login on page reload
    if (authLoading) return;
    if (!isAuthenticated) {
      void navigate("/login");
      return;
    }
    void api.get<ProfileWithStats & { email?: string }>("/profile").then((d) => {
      setForm({
        displayName: d.displayName,
        bio: d.bio ?? "",
        aboutMe: d.aboutMe ?? "",
        jobTitle: d.jobTitle ?? "",
        company: d.company ?? "",
        location: d.location ?? "",
        blogTitle: d.blogTitle ?? "",
        blogDescription: d.blogDescription ?? "",
      });
      setSocialLinks(
        d.socialLinks.map((l) => ({ platform: l.platform, url: l.url, label: l.label ?? "" })),
      );
      setAvatarPreview(d.avatarUrl);
      if (d.email) {
        setCurrentEmail(d.email);
        setNewEmail(d.email);
      }
    });
  }, [authLoading, isAuthenticated, navigate]);

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("avatar", file);
    try {
      const r = await api.upload<{ avatarUrl: string }>("/profile/avatar", fd);
      setAvatarPreview(r.avatarUrl);
      void queryClient.invalidateQueries({ queryKey: queryKeys.profile.all });
      setMessage({ text: t("settings_saved"), type: "success" });
    } catch (err) {
      setMessage({ text: getErrorMessage(err, t("upload_failed")), type: "error" });
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    setMessage(null);
    try {
      await api.put("/profile", form);
      await api.put("/profile/social-links", { links: socialLinks.filter((l) => l.url.trim()) });
      // Refresh Header/Sidebar profile & site settings caches immediately
      void queryClient.invalidateQueries({ queryKey: queryKeys.profile.all });
      await refreshSiteSettings();
      setMessage({ text: t("settings_saved"), type: "success" });
    } catch {
      setMessage({ text: t("admin_save_failed"), type: "error" });
    } finally {
      setIsSaving(false);
    }
  };

  const handleAccountSave = async () => {
    setAccountMessage(null);

    if (!currentPassword) {
      setAccountMessage({ type: "error", text: t("settings_current_password_required") });
      currentPasswordRef.current?.focus();
      return;
    }

    if (!newPassword && confirmPassword) {
      setAccountMessage({ type: "error", text: t("settings_new_password_required") });
      newPasswordRef.current?.focus();
      return;
    }

    if (newPassword && newPassword !== confirmPassword) {
      setAccountMessage({ type: "error", text: t("settings_password_mismatch") });
      confirmPasswordRef.current?.focus();
      return;
    }

    if (newPassword && newPassword === currentPassword) {
      setAccountMessage({ type: "error", text: t("settings_password_same") });
      newPasswordRef.current?.focus();
      return;
    }

    if (newEmail === currentEmail && !newPassword) return;

    setAccountSaving(true);
    try {
      const payload: { email?: string; currentPassword: string; newPassword?: string } = {
        currentPassword,
      };
      if (newEmail !== currentEmail) payload.email = newEmail;
      if (newPassword) payload.newPassword = newPassword;
      await api.put("/profile/account", payload);
      setAccountMessage({ type: "success", text: t("settings_account_updated") });
      setCurrentEmail(newEmail);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      let errorMessage = getErrorMessage(err, t("request_failed"));

      if (errorMessage === "Current password is incorrect.") {
        errorMessage = t("settings_current_password_wrong");
        currentPasswordRef.current?.focus();
      } else if (errorMessage === "New password must be different from current password.") {
        errorMessage = t("settings_password_same");
        newPasswordRef.current?.focus();
      }

      setAccountMessage({
        type: "error",
        text: errorMessage,
      });
    } finally {
      setAccountSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <SEOHead title={t("settings_title")} />
      <div className="flex items-center justify-between">
        <h1 className="flex items-center gap-2 text-2xl font-bold text-[var(--color-text)]">
          <User className="h-6 w-6" />
          {t("settings_title")}
        </h1>
        <Button onClick={handleSave} disabled={isSaving}>
          <Save className="mr-1 h-4 w-4" />
          {isSaving ? t("settings_saving") : t("settings_save")}
        </Button>
      </div>
      {/* Show save result with color based on success/error type */}
      {message && (
        <div
          className={`rounded-lg p-3 text-sm ${
            message.type === "success"
              ? "bg-green-50 text-green-600 dark:bg-green-900/20"
              : "bg-[var(--color-destructive-light)] text-[var(--color-destructive)]"
          }`}
        >
          {message.text}
        </div>
      )}
      <Card>
        <CardContent className="p-8">
          <h2 className="mb-4 font-semibold text-[var(--color-text)]">{t("settings_avatar")}</h2>
          <div className="flex items-center gap-4">
            {avatarPreview ? (
              <img src={avatarPreview} alt="" className="h-24 w-24 rounded-full object-cover" />
            ) : (
              <DefaultAvatar size={96} />
            )}
            <div className="flex flex-col gap-2">
              <label className="cursor-pointer">
                <input
                  type="file"
                  accept="image/*"
                  className="peer sr-only"
                  onChange={handleAvatarUpload}
                />
                <span className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] px-3 py-2 text-sm text-[var(--color-text)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--color-primary)] hover:bg-[var(--color-background)]">
                  <Upload className="h-4 w-4" />
                  {t("settings_avatar_upload")}
                </span>
              </label>
              {avatarPreview && (
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={async () => {
                    try {
                      await api.delete("/profile/avatar");
                      setAvatarPreview(null);
                      void queryClient.invalidateQueries({ queryKey: queryKeys.profile.all });
                    } catch {
                      setMessage({ text: t("request_failed"), type: "error" });
                    }
                  }}
                >
                  <Trash2 className="mr-1 h-4 w-4" />
                  {t("delete")}
                </Button>
              )}
              <p className="text-xs text-[var(--color-text-secondary)]">
                JPEG, PNG, WebP, GIF (max 5MB)
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-8">
          <h2 className="mb-4 font-semibold text-[var(--color-text)]">
            {t("settings_basic_info")}
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-[var(--color-text)]">
                {t("settings_display_name")}
              </label>
              <Input
                value={form.displayName ?? ""}
                onChange={(e) => {
                  setForm((f) => ({ ...f, displayName: e.target.value }));
                }}
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-[var(--color-text)]">
                {t("settings_bio")}
              </label>
              <Input
                value={form.bio ?? ""}
                onChange={(e) => {
                  setForm((f) => ({ ...f, bio: e.target.value }));
                }}
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-[var(--color-text)]">
                {t("settings_job_title")}
              </label>
              <Input
                value={form.jobTitle ?? ""}
                onChange={(e) => {
                  setForm((f) => ({ ...f, jobTitle: e.target.value }));
                }}
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-[var(--color-text)]">
                {t("settings_company")}
              </label>
              <Input
                value={form.company ?? ""}
                onChange={(e) => {
                  setForm((f) => ({ ...f, company: e.target.value }));
                }}
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-[var(--color-text)]">
                {t("settings_location")}
              </label>
              <Input
                value={form.location ?? ""}
                onChange={(e) => {
                  setForm((f) => ({ ...f, location: e.target.value }));
                }}
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-[var(--color-text)]">
                {t("settings_blog_title")}
              </label>
              <Input
                value={form.blogTitle ?? ""}
                onChange={(e) => {
                  setForm((f) => ({ ...f, blogTitle: e.target.value }));
                }}
              />
            </div>
          </div>
          <div className="mt-4">
            <div className="mb-1 flex items-center justify-between">
              <label className="text-sm font-medium text-[var(--color-text)]">
                {t("settings_about")}
              </label>
              <div className="flex rounded-lg border border-[var(--color-border)]">
                <button
                  type="button"
                  onClick={() => {
                    setAboutPreviewMode(false);
                  }}
                  className={`flex items-center gap-1 px-3 py-1 text-xs ${!aboutPreviewMode ? "bg-[var(--color-primary)] text-white" : "text-[var(--color-text-secondary)]"} rounded-l-lg`}
                >
                  <Edit3 className="h-3 w-3" />
                  {t("settings_about_edit")}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setAboutHtml(await parseMarkdown(form.aboutMe ?? ""));
                    setAboutPreviewMode(true);
                  }}
                  className={`flex items-center gap-1 px-3 py-1 text-xs ${aboutPreviewMode ? "bg-[var(--color-primary)] text-white" : "text-[var(--color-text-secondary)]"} rounded-r-lg`}
                >
                  <Eye className="h-3 w-3" />
                  {t("settings_about_preview")}
                </button>
              </div>
            </div>
            {aboutPreviewMode ? (
              <div className="min-h-[160px] rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
                {aboutHtml ? (
                  <div
                    className="prose dark:prose-invert max-w-none"
                    dangerouslySetInnerHTML={{ __html: sanitizeHtml(aboutHtml) }}
                  />
                ) : (
                  <p className="text-sm text-[var(--color-text-secondary)]">
                    {t("settings_about_empty")}
                  </p>
                )}
              </div>
            ) : (
              <>
                <input
                  ref={aboutToolbarFileRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void uploadAndInsertAboutImage(file);
                    e.target.value = "";
                  }}
                />
                <MarkdownToolbar
                  textareaRef={aboutTextareaRef}
                  value={form.aboutMe ?? ""}
                  onChange={(v) => {
                    setForm((f) => ({ ...f, aboutMe: v }));
                  }}
                  onImageUpload={() => aboutToolbarFileRef.current?.click()}
                />
                <Textarea
                  ref={aboutTextareaRef}
                  value={form.aboutMe ?? ""}
                  onChange={(e) => {
                    setForm((f) => ({ ...f, aboutMe: e.target.value }));
                  }}
                  onPaste={handleAboutPaste}
                  onDrop={handleAboutDrop}
                  onDragOver={(e) => {
                    e.preventDefault();
                  }}
                  rows={6}
                  disabled={isAboutUploading}
                  placeholder={isAboutUploading ? t("uploading") + "..." : undefined}
                  className="rounded-t-none border-t-0"
                />
              </>
            )}
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-8">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-semibold text-[var(--color-text)]">{t("profile_social_links")}</h2>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setSocialLinks((p) => [...p, { platform: "website", url: "", label: "" }]);
              }}
            >
              <Plus className="mr-1 h-4 w-4" />
              {t("add")}
            </Button>
          </div>
          <div className="flex flex-col gap-3">
            {socialLinks.map((l, i) => (
              <div key={i} className="flex items-center gap-2">
                <select
                  value={l.platform}
                  onChange={(e) => {
                    setSocialLinks((p) =>
                      p.map((x, j) => (j === i ? { ...x, platform: e.target.value } : x)),
                    );
                  }}
                  className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-2 text-sm text-[var(--color-text)]"
                >
                  {Object.entries(SOCIAL_PLATFORMS).map(([k, p]) => (
                    <option key={k} value={k}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <Input
                  placeholder="URL"
                  value={l.url}
                  onChange={(e) => {
                    setSocialLinks((p) =>
                      p.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)),
                    );
                  }}
                  className="flex-1"
                />
                <Input
                  placeholder="Label"
                  value={l.label}
                  onChange={(e) => {
                    setSocialLinks((p) =>
                      p.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)),
                    );
                  }}
                  className="w-32"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("delete")}
                  onClick={() => {
                    setSocialLinks((p) => p.filter((_, j) => j !== i));
                  }}
                >
                  <Trash2 className="h-4 w-4 text-[var(--color-destructive)]" />
                </Button>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Account Settings */}
      <Card>
        <CardContent className="p-8">
          <h2 className="mb-4 flex items-center gap-2 font-semibold text-[var(--color-text)]">
            <KeyRound className="h-5 w-5" />
            {t("settings_account")}
          </h2>
          {accountMessage && (
            <div
              className={`mb-4 rounded-lg p-3 text-sm ${accountMessage.type === "success" ? "bg-[var(--color-success-light)] text-[var(--color-success)]" : "bg-[var(--color-destructive-light)] text-[var(--color-destructive)]"}`}
            >
              {accountMessage.text}
            </div>
          )}
          <div className="flex flex-col gap-4">
            <div>
              <label className="mb-1 block text-sm font-medium text-[var(--color-text)]">
                {t("settings_email")}
              </label>
              <Input
                type="email"
                value={newEmail}
                onChange={(e) => {
                  setNewEmail(e.target.value);
                }}
                placeholder="admin@example.com"
              />
            </div>
            <hr className="border-[var(--color-border)]" />
            <div>
              <label className="mb-1 block text-sm font-medium text-[var(--color-text)]">
                {t("settings_current_password")}{" "}
                <span className="text-[var(--color-destructive)]">*</span>
              </label>
              <Input
                ref={currentPasswordRef}
                type="password"
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                }}
                placeholder="••••••••"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-sm font-medium text-[var(--color-text)]">
                  {t("settings_new_password")}
                </label>
                <Input
                  ref={newPasswordRef}
                  type="password"
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                  }}
                  placeholder="••••••••"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-[var(--color-text)]">
                  {t("settings_confirm_password")}
                </label>
                <Input
                  ref={confirmPasswordRef}
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                  }}
                  placeholder="••••••••"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <Button onClick={handleAccountSave} disabled={accountSaving} variant="outline">
                <KeyRound className="mr-1 h-4 w-4" />
                {accountSaving ? t("loading") : t("settings_update_account")}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
