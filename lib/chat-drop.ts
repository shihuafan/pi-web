import type { Translate } from "./i18n/types";
import type { NoticeType } from "./notice-queue";
import type { SessionReferenceTarget } from "./session-reference-target";
import { errorMessage } from "./errors";
import type { ChatFileAttachment } from "./composer-files";
import { formatImageBytes } from "./model-image-limits";
import {
  collectDroppedItems,
  chatUploadAttachments,
  MAX_UPLOAD_TOTAL_BYTES,
  splitDroppedItems,
  summarizeNames,
  uploadFiles,
  uploadTotalBytes,
  type DroppedItem,
  type UploadProgress,
} from "./file-upload-client";

// Images attach to the prompt. Other files and folders use the file API's chat
// storage under the working directory and come back as attachment chips.
// The composer's attach button takes the same path.

/** The parts of the composer a drop writes to. */
export interface ChatDropComposer {
  insertText: (text: string) => void;
  addSessionReference: (reference: SessionReferenceTarget) => void;
  addImages: (files: File[]) => void;
  addFiles: (files: ChatFileAttachment[]) => void;
}

/** Where a drop on the chat goes: the chat's folder, its composer and its notices. */
export type ChatUploadProgress = "checking" | "preparing" | UploadProgress;

export interface ChatDropTarget {
  /** The session's folder, or the new session's; none yet asks for one. */
  cwd: string | null | undefined;
  /** Read when the drop lands: the composer may mount after the target is built. */
  composerRef: { readonly current: ChatDropComposer | null } | undefined;
  addNotice: (notice: { type: NoticeType; message: string }) => void;
  t: Translate;
  onFilesUploaded?: () => void;
  onUploadProgress?: (id: symbol, progress: ChatUploadProgress | null) => void;
  isCurrent?: () => boolean;
  /** The file API's upload; passed in by tests. */
  upload?: typeof uploadFiles;
}

/** Uploads dropped files and folders into the chat's folder and mentions what is there. */
export async function uploadDroppedItems(dropped: DroppedItem[], target: ChatDropTarget): Promise<void> {
  const { cwd, composerRef, addNotice, t, onFilesUploaded, upload = uploadFiles } = target;
  if (!cwd) {
    addNotice({ type: "warning", message: t("chat.dropNeedsCwd") });
    return;
  }
  const names = (list: string[]) => summarizeNames(list, (count) => t("files.moreNames", { count }));
  const id = Symbol();
  const progress = (value: ChatUploadProgress | null) => target.onUploadProgress?.(id, value);
  progress("checking");
  try {
    const { items, empty, failed } = await collectDroppedItems(dropped);
    if (failed.length > 0) {
      addNotice({ type: "error", message: t("chat.dropFailed", { message: names(failed.map((item) => `${item.name}: ${item.error}`)) }) });
    }
    if (empty.length > 0) addNotice({ type: "warning", message: t("files.folderEmpty", { names: empty.join(", ") }) });
    if (items.length === 0) return;
    const total = uploadTotalBytes(items);
    if (total > MAX_UPLOAD_TOTAL_BYTES) {
      addNotice({ type: "error", message: t("files.uploadTooLarge", { size: formatImageBytes(total), limit: formatImageBytes(MAX_UPLOAD_TOTAL_BYTES) }) });
      return;
    }
    progress("preparing");
    const { status, data } = await upload(cwd, items, "chat", progress);
    if (status !== 200 && status !== 207) throw new Error(data.error ?? `HTTP ${status}`);
    const uploaded = data.uploaded ?? [];
    if (uploaded.length > 0) {
      if (!data.relativeDirectory) throw new Error("Missing upload directory");
      const files = chatUploadAttachments(items, uploaded, data.relativeDirectory);
      if (files.length && (target.isCurrent?.() ?? true)) composerRef?.current?.addFiles(files);
      addNotice({ type: "success", message: t("chat.dropUploaded", { count: uploaded.length }) });
      onFilesUploaded?.();
    }
    const errors = data.errors ?? [];
    if (errors.length > 0) {
      addNotice({ type: "error", message: t("chat.dropFailed", { message: names(errors.map((failure) => `${failure.name}: ${failure.error}`)) }) });
    }
  } catch (uploadError) {
    addNotice({ type: "error", message: t("chat.dropFailed", { message: errorMessage(uploadError) }) });
  } finally {
    progress(null);
  }
}

/** A drop on the chat: a session row, an explorer row's mention, or files and folders. */
export function dropIntoChat(
  items: DroppedItem[],
  target: ChatDropTarget,
  session?: SessionReferenceTarget,
  mention?: string,
): void {
  const composer = target.composerRef?.current;
  // A dragged session row quotes it: it joins the composer as a chip and its
  // token is written when the message is sent (#1716).
  if (session) {
    composer?.addSessionReference(session);
    return;
  }
  // A dragged explorer row: its mention, as the row's Mention button inserts it.
  if (mention) {
    composer?.insertText(mention);
    return;
  }
  const { images, uploads } = splitDroppedItems(items);
  if (images.length > 0) composer?.addImages(images);
  if (uploads.length > 0) void uploadDroppedItems(uploads, target);
}

/** Files picked with the composer's attach button, dropped on the chat. */
export function attachFilesToChat(files: File[], target: ChatDropTarget): void {
  dropIntoChat(files.map((file) => ({ kind: "file", file })), target);
}
