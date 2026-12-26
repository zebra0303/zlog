import { useEffect, useState, useRef, useCallback } from "react";
import { useParams, useNavigate, useLocation } from "react-router";
import { Eye, Edit3, Save, ArrowLeft, ImageIcon, Upload, Loader2 } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Input, Card, CardContent, useConfirm, useToast } from "@/shared/ui";
import { MarkdownToolbar } from "@/shared/ui/MarkdownToolbar";
import { SEOHead } from "@/features/site-settings/ui/SEOHead";
import { api } from "@/shared/api/client";
import { sanitizeHtml as secureSanitizeHtml } from "@/shared/lib/security/sanitize";
import { useCategories } from "@/shared/api/queries";
import { queryKeys } from "@/shared/api/queryKeys";
import { parseMarkdown } from "@/shared/lib/markdown/parser";
import { useAuthStore } from "@/features/auth/model/store";
import { useI18n } from "@/shared/i18n";
import { getErrorMessage } from "@/shared/lib/getErrorMessage";
import type { PostWithCategory, CreatePostRequest, PostTemplate } from "@zlog/shared";
import { processEditorShortcuts } from "@/features/markdown/lib/editor-shortcuts";
import { useUndoRedo } from "@/shared/hooks/useUndoRedo";

type ViewMode = "edit" | "preview";

export default function PostEditorPage() {
  const sanitizeCoverImageUrl = (value: string): string => {
    const trimmed = value.trim();
    if (!trimmed) return "";

    // Allow relative URLs (they don't have a protocol)
    try {
      const url = new URL(trimmed, window.location.origin);
      const protocol = url.protocol.toLowerCase();

      if (protocol === "http:" || protocol === "https:") {
        return trimmed;
      }

      // Optionally allow data URLs for images only
      if (protocol === "data:" && trimmed.toLowerCase().startsWith("data:image/")) {
        return trimmed;
      }

      // Disallow all other protocols (e.g., javascript:, vbscript:, file:, etc.)
      return "";
    } catch {
      // If URL construction fails, keep the original if it looks like a relative path
      if (trimmed.startsWith("/") || trimmed.startsWith("./") || trimmed.startsWith("../")) {
        return trimmed;
      }
      return "";
    }
  };

  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const listFrom = (location.state as { from?: string } | null)?.from ?? "/";
  const { isAuthenticated, isLoading: authLoading } = useAuthStore();
  const { t } = useI18n();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  // Form State
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [tags, setTags] = useState("");
  const [coverImage, setCoverImage] = useState("");

  // UI State
  const [sanitizedHtml, setSanitizedHtml] = useState("");
  const [viewMode, setViewMode] = useState<ViewMode>("edit");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isCoverUploading, setIsCoverUploading] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const toolbarFileRef = useRef<HTMLInputElement>(null);

  // Track unsaved changes without causing re-renders
  const isDirtyRef = useRef(false);
  const savedSnapshot = useRef({
    title: "",
    content: "",
    categoryId: "",
    tags: "",
    coverImage: "",
  });

  // Undo/redo history for editor content
  const { push: pushHistory, reset: resetHistory, undo, redo, canUndo, canRedo } = useUndoRedo("");

  // Wrapper that updates content and pushes to undo history
  const setContentWithHistory = useCallback(
    (val: string) => {
      setContent(val);
      pushHistory(val);
    },
    [pushHistory],
  );

  const handleUndo = useCallback(() => {
    const prev = undo();
    if (prev !== null) setContent(prev);
  }, [undo]);

  const handleRedo = useCallback(() => {
    const next = redo();
    if (next !== null) setContent(next);
  }, [redo]);

  // Queries — shared hook for categories, centralized keys for the rest
  const { data: categories = [] } = useCategories();

  const { data: allTags = [] } = useQuery({
    queryKey: queryKeys.tags.all,
    queryFn: () => api.get<string[]>("/posts/tags").catch(() => []),
  });

  const { data: templates = [] } = useQuery({
    queryKey: queryKeys.templates.all,
    queryFn: () => api.get<PostTemplate[]>("/templates").catch(() => []),
  });

  const { data: post } = useQuery({
    queryKey: queryKeys.posts.detail(id ?? ""),
    queryFn: () => api.get<PostWithCategory>(`/posts/${id}`),
    enabled: !!id,
  });

  const { confirm } = useConfirm();

  const handleTemplateSelect = async (templateId: string) => {
    if (!templateId) return;
    const template = templates.find((t) => t.id === templateId);
    if (!template) return;

    if (content.trim()) {
      const isConfirmed = await confirm(t("editor_template_confirm"));
      if (!isConfirmed) return;
    }

    setContentWithHistory(template.content);
  };

  // Sync post data to form and update saved snapshot
  useEffect(() => {
    if (post) {
      const t = post.title;
      const c = post.content;
      const catId = post.categoryId ?? "";
      const ci = post.coverImage ?? "";
      const tg = post.tags.map((tg) => tg.name).join(", ");
      setTitle(t);
      setContent(c);
      // Reset undo history baseline to loaded content so Cmd+Z never wipes the loaded post
      resetHistory(c);
      setCategoryId(catId);
      setCoverImage(ci);
      setTags(tg);
      // Store snapshot of saved state for dirty-checking
      savedSnapshot.current = { title: t, content: c, categoryId: catId, tags: tg, coverImage: ci };
      isDirtyRef.current = false;
    }
  }, [post, resetHistory]);

  // Auth check (wait for initial checkAuth to finish so browser refresh does not redirect early)
  useEffect(() => {
    if (authLoading) return;
    if (!isAuthenticated) {
      void navigate("/login");
    }
  }, [authLoading, isAuthenticated, navigate]);

  // Warn user before leaving with unsaved changes
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (isDirtyRef.current) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => {
      window.removeEventListener("beforeunload", handler);
    };
  }, []);

  // Track dirty state by comparing current form values to saved snapshot
  useEffect(() => {
    const s = savedSnapshot.current;
    isDirtyRef.current =
      title !== s.title ||
      content !== s.content ||
      categoryId !== s.categoryId ||
      tags !== s.tags ||
      coverImage !== s.coverImage;
  }, [title, content, categoryId, tags, coverImage]);

  // Tag suggestions
  useEffect(() => {
    const parts = tags.split(",");
    const lastPart = parts[parts.length - 1]?.trim().toLowerCase();
    if (!lastPart) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    const existingTags = new Set(parts.slice(0, -1).map((t) => t.trim().toLowerCase()));
    const matches = allTags
      .filter(
        (t) =>
          t.toLowerCase().startsWith(lastPart) &&
          !existingTags.has(t.toLowerCase()) &&
          t.toLowerCase() !== lastPart,
      )
      .slice(0, 5);
    setSuggestions(matches);
    setShowSuggestions(matches.length > 0);
    setHighlightedIndex(0);
  }, [tags, allTags]);

  const handleSuggestionClick = (suggestion: string) => {
    const parts = tags.split(",");
    parts[parts.length - 1] = ` ${suggestion}`;
    setTags(`${parts.join(", ")}, `);
    setShowSuggestions(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showSuggestions || suggestions.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === "Tab" || e.key === "Enter") {
      e.preventDefault();
      const selected = suggestions[highlightedIndex];
      if (selected) handleSuggestionClick(selected);
    } else if (e.key === "Escape") {
      setShowSuggestions(false);
    }
  };

  // Markdown preview debounce
  useEffect(() => {
    const timer = setTimeout(() => {
      void parseMarkdown(content).then((html) => {
        setSanitizedHtml(html);
      });
    }, 150);
    return () => {
      clearTimeout(timer);
    };
  }, [content]);

  const uploadAndInsertImage = useCallback(
    async (file: File) => {
      const textarea = textareaRef.current;
      if (!textarea) return;

      setError(null);
      setIsUploading(true);

      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const placeholder = `![${t("editor_image_uploading")}](uploading)\n`;
      const before = content.slice(0, start);
      const after = content.slice(end);
      const withPlaceholder = before + placeholder + after;
      setContent(withPlaceholder);

      try {
        const fd = new FormData();
        fd.append("image", file);
        const res = await api.upload<{ url: string; width: number; height: number }>(
          "/upload/image",
          fd,
        );
        const markdown = `![${file.name}](${res.url}?align=center&width=${res.width}&height=${res.height})\n`;
        setContent((prev) => {
          const next = prev.replace(placeholder, markdown);
          pushHistory(next);
          return next;
        });
      } catch {
        setContent((prev) => prev.replace(placeholder, ""));
        setError(t("upload_failed"));
      } finally {
        setIsUploading(false);
      }
    },
    [content, pushHistory, t],
  );

  const handlePaste = useCallback(
    async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = e.clipboardData.items;
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          e.preventDefault();
          const file = item.getAsFile();
          if (file) await uploadAndInsertImage(file);
          return;
        }
      }
    },
    [uploadAndInsertImage],
  );

  const handleDrop = useCallback(
    async (e: React.DragEvent<HTMLTextAreaElement>) => {
      const files = e.dataTransfer.files;
      for (const file of files) {
        if (file.type.startsWith("image/")) {
          e.preventDefault();
          await uploadAndInsertImage(file);
          return;
        }
      }
    },
    [uploadAndInsertImage],
  );

  const handleDragOver = useCallback((e: React.DragEvent<HTMLTextAreaElement>) => {
    if ([...e.dataTransfer.items].some((i) => i.type.startsWith("image/"))) {
      e.preventDefault();
    }
  }, []);

  // Tab / Shift+Tab indent/outdent + Enter auto-continue list handler + Undo/Redo shortcuts
  const handleTextareaKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      const textarea = textareaRef.current;
      if (!textarea) return;

      const mod = e.metaKey || e.ctrlKey;

      const keyLower = e.key.toLowerCase();

      // Ctrl/Cmd+Z = undo, Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y = redo (Shift+z produces uppercase "Z")
      if (mod && keyLower === "z" && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
        return;
      }
      if (mod && ((keyLower === "z" && e.shiftKey) || keyLower === "y")) {
        e.preventDefault();
        handleRedo();
        return;
      }

      const result = processEditorShortcuts(
        e.key,
        e.shiftKey,
        e.nativeEvent.isComposing,
        e.ctrlKey,
        e.metaKey,
        textarea.selectionStart,
        textarea.selectionEnd,
        textarea.value,
      );

      if (result) {
        e.preventDefault();
        setContentWithHistory(result.newValue);
        requestAnimationFrame(() => {
          textarea.selectionStart = result.newStart;
          textarea.selectionEnd = result.newEnd;
        });
      }
    },
    [setContentWithHistory, handleUndo, handleRedo],
  );

  const handleCoverUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setIsCoverUploading(true);
    try {
      const fd = new FormData();
      fd.append("image", file);
      const res = await api.upload<{ url: string }>("/upload/image", fd);
      setCoverImage(res.url);
    } catch {
      setError(t("editor_cover_upload_failed"));
    } finally {
      setIsCoverUploading(false);
      e.target.value = "";
    }
  };

  // Mutations
  const createMutation = useMutation({
    mutationFn: (payload: CreatePostRequest) => api.post<{ slug: string }>("/posts", payload),
    onSuccess: (data, variables) => {
      isDirtyRef.current = false; // Reset dirty flag on successful save
      void queryClient.invalidateQueries({ queryKey: queryKeys.posts.all });
      showToast(t("post_saved_success") || "Post saved successfully.", "success");
      if (variables.status === "published" && data.slug) {
        void navigate(`/posts/${data.slug}`, { state: { from: listFrom } });
      } else {
        void navigate(listFrom);
      }
    },
    onError: (err) => {
      setError(getErrorMessage(err, t("request_failed")));
    },
  });

  const updateMutation = useMutation({
    mutationFn: (payload: CreatePostRequest) => api.put<{ slug: string }>(`/posts/${id}`, payload),
    onSuccess: (data, variables) => {
      isDirtyRef.current = false; // Reset dirty flag on successful save
      void queryClient.invalidateQueries({ queryKey: queryKeys.posts.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.posts.detail(id ?? "") });
      showToast(t("post_saved_success") || "Post updated successfully.", "success");
      if (variables.status === "published" && data.slug) {
        void navigate(`/posts/${data.slug}`, { state: { from: listFrom } });
      } else {
        void navigate(listFrom);
      }
    },
    onError: (err) => {
      setError(getErrorMessage(err, t("request_failed")));
    },
  });

  const handleSave = (s: "draft" | "published") => {
    if (!title.trim() || !content.trim()) {
      setError(t("editor_title_content_required"));
      return;
    }
    if (s === "published" && !categoryId) {
      setError(t("editor_category_required"));
      return;
    }
    setError(null);

    const tagList = tags
      .split(",")
      .map((tg) => tg.trim())
      .filter(Boolean);

    const safeCover = sanitizeCoverImageUrl(coverImage);
    const payload: CreatePostRequest = {
      title,
      content,
      categoryId: categoryId || undefined,
      status: s,
      tags: tagList.length > 0 ? tagList : undefined,
      coverImage: safeCover || null,
    };

    if (id) {
      updateMutation.mutate(payload);
    } else {
      createMutation.mutate(payload);
    }
  };

  const isSaving = createMutation.isPending || updateMutation.isPending;

  return (
    <div className="flex flex-col gap-4">
      <SEOHead title={id ? t("editor_edit_post") : t("editor_new_post")} />
      <div className="flex items-center justify-between">
        <Button
          variant="ghost"
          size="sm"
          onClick={async () => {
            // Confirm via accessible ConfirmModal before navigating away with unsaved changes
            if (isDirtyRef.current) {
              const confirmed = await confirm(t("editor_unsaved_confirm"));
              if (!confirmed) return;
            }
            void navigate(-1);
          }}
        >
          <ArrowLeft className="mr-1 h-4 w-4" />
          {t("editor_back")}
        </Button>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              handleSave("draft");
            }}
            disabled={isSaving}
          >
            {t("editor_draft")}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              handleSave("published");
            }}
            disabled={isSaving}
          >
            <Save className="mr-1 h-4 w-4" />
            {isSaving ? t("loading") : t("editor_publish")}
          </Button>
        </div>
      </div>
      {error && (
        <div className="rounded-lg bg-[var(--color-destructive-light)] p-3 text-sm text-[var(--color-destructive)]">
          {error}
        </div>
      )}
      {isUploading && (
        <div className="flex items-center gap-2 rounded-lg bg-[var(--color-primary)]/10 p-3 text-sm text-[var(--color-primary)]">
          <ImageIcon className="h-4 w-4 animate-pulse" />
          {t("editor_image_uploading")}
        </div>
      )}
      <div className="border-border flex border-b" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === "edit"}
          onClick={() => {
            setViewMode("edit");
          }}
          className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium transition-colors ${viewMode === "edit" ? "border-primary text-primary border-b-2" : "text-text-secondary hover:text-text"}`}
        >
          <Edit3 className="h-4 w-4" />
          {t("edit")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === "preview"}
          onClick={() => {
            setViewMode("preview");
          }}
          className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium transition-colors ${viewMode === "preview" ? "border-primary text-primary border-b-2" : "text-text-secondary hover:text-text"}`}
        >
          <Eye className="h-4 w-4" />
          {t("preview")}
        </button>
      </div>
      {/* Mobile: stack title above category+template; Desktop: single row */}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        <Input
          placeholder={t("editor_title_placeholder")}
          aria-label={t("editor_title_placeholder")}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
          }}
          autoFocus={!id}
          className="min-w-0 flex-1 text-lg font-bold"
        />
        <div className="flex gap-3">
          <select
            value={categoryId}
            title={t("editor_category_select")}
            aria-label={t("editor_category_select")}
            onChange={(e) => {
              setCategoryId(e.target.value);
            }}
            className="border-border bg-surface text-text rounded-lg border px-3 py-2 text-sm"
          >
            <option value="">{t("editor_category_select")}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          {templates.length > 0 && (
            <select
              value=""
              title={t("editor_template_select")}
              aria-label={t("editor_template_select")}
              onChange={(e) => {
                void handleTemplateSelect(e.target.value);
              }}
              className="border-border bg-surface text-text rounded-lg border px-3 py-2 text-sm"
            >
              <option value="">{t("editor_template_select")}</option>
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      {/* Mobile: stack tags above cover image; Desktop: side by side */}
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="relative sm:flex-1">
          <Input
            placeholder={t("editor_tag_placeholder")}
            value={tags}
            onChange={(e) => {
              setTags(e.target.value);
            }}
            onKeyDown={handleKeyDown}
            onBlur={() => {
              // Delay hiding so click event can fire
              setTimeout(() => {
                setShowSuggestions(false);
              }, 200);
            }}
            className="w-full"
            autoComplete="off"
          />
          {showSuggestions && (
            <div className="border-border bg-surface absolute top-full left-0 z-10 mt-1 w-full overflow-hidden rounded-lg border shadow-lg">
              {suggestions.map((suggestion, index) => (
                <button
                  key={suggestion}
                  type="button"
                  className={`hover:bg-background/80 block w-full px-3 py-2 text-left text-sm ${index === highlightedIndex ? "bg-primary/10 text-primary" : "text-text"}`}
                  onClick={() => {
                    handleSuggestionClick(suggestion);
                  }}
                  onMouseEnter={() => {
                    setHighlightedIndex(index);
                  }}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 sm:flex-1">
          <Input
            placeholder={t("editor_cover_image_placeholder")}
            value={coverImage}
            onChange={(e) => {
              // Keep raw value while typing; sanitize on blur, save, and preview
              setCoverImage(e.target.value);
            }}
            onBlur={(e) => {
              if (e.target.value.trim()) {
                setCoverImage(sanitizeCoverImageUrl(e.target.value));
              }
            }}
            className="flex-1"
          />
          <label className="border-border text-text hover:bg-background inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2 py-1.5 text-xs focus-within:ring-2 focus-within:ring-[var(--color-primary)]">
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={handleCoverUpload}
              disabled={isCoverUploading}
            />
            {isCoverUploading ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Upload className="h-3 w-3" />
            )}
            {isCoverUploading ? t("uploading") : t("upload")}
          </label>
          {coverImage && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setCoverImage("");
              }}
              className="shrink-0 text-xs text-[var(--color-destructive)] hover:underline"
            >
              {t("editor_cover_delete")}
            </button>
          )}
        </div>
      </div>
      <div>
        <input
          ref={toolbarFileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void uploadAndInsertImage(file);
            e.target.value = "";
          }}
        />
        {viewMode === "edit" && (
          <>
            <MarkdownToolbar
              textareaRef={textareaRef}
              value={content}
              onChange={setContentWithHistory}
              onImageUpload={() => toolbarFileRef.current?.click()}
              onUndo={handleUndo}
              onRedo={handleRedo}
              canUndo={canUndo}
              canRedo={canRedo}
            />
            <textarea
              ref={textareaRef}
              value={content}
              onChange={(e) => {
                setContentWithHistory(e.target.value);
              }}
              onKeyDown={handleTextareaKeyDown}
              onPaste={handlePaste}
              onDrop={handleDrop}
              onDragOver={handleDragOver}
              placeholder={t("editor_content_placeholder")}
              className="border-border bg-surface text-text placeholder:text-text-secondary focus:ring-primary min-h-[calc(100vh-22rem)] w-full resize-y rounded-lg rounded-t-none border border-t-0 p-4 font-mono text-sm focus:ring-2 focus:outline-none"
            />
          </>
        )}
        {viewMode === "preview" && (
          <>
            {sanitizeCoverImageUrl(coverImage) && (
              <img
                src={sanitizeCoverImageUrl(coverImage)}
                alt={title || "Cover"}
                className="mb-4 h-auto w-full rounded-xl"
              />
            )}
            <Card className="w-full">
              <CardContent className="pt-6">
                {/* 
                  CodeQL Alert: DOM text reinterpreted as HTML
                  False Positive: `sanitizedHtml` is generated by `parseMarkdown` which explicitly uses 
                  `rehype-sanitize` to strip unsafe HTML tags and attributes (XSS protection).
                  Post-processing steps in `parseMarkdown` also encode user input (e.g. mermaid blocks).
                  Additionally, DOMPurify is run before rendering for maximum safety.
                */}
                <div
                  className="prose prose-lg dark:prose-invert max-w-none"
                  dangerouslySetInnerHTML={{ __html: secureSanitizeHtml(sanitizedHtml) }}
                />
                {!sanitizedHtml && <p className="text-text-secondary">{t("preview")}...</p>}
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
