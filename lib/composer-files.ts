export interface ChatFileAttachment {
  /** Server path relative to the session's working directory. */
  path: string;
  isDir: boolean;
}

export function chatFileName(file: ChatFileAttachment): string {
  return file.path.split("/").at(-1) ?? file.path;
}

export function mergeChatFiles(...lists: (readonly ChatFileAttachment[] | undefined)[]): ChatFileAttachment[] {
  const byPath = new Map<string, ChatFileAttachment>();
  for (const files of lists) for (const file of files ?? []) byPath.set(file.path, file);
  return [...byPath.values()];
}

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Keep the draft text clean and send a local Markdown link the session can open. */
export function withChatFiles(text: string, files: readonly ChatFileAttachment[]): string {
  if (!files.length) return text;
  const body = text.startsWith("!") ? `\\${text.trimEnd()}` : text.trimEnd();
  const links = files.map((file) => {
    const label = chatFileName(file).replace(/[\r\n\t]/g, " ").replace(/[\\[\]`*_~<>]/g, "\\$&");
    const path = file.path.split("/").map(encodeSegment).join("/");
    return `- [${label}](./${path}${file.isDir ? "/" : ""})`;
  }).join("\n");
  return body ? `${body}${/^\/\S+$/.test(body) ? " " : ""}\n\n${links}` : links;
}

/** Restore sent attachments as chips on a retry, recall or message edit. */
export function splitChatFiles(message: string): { text: string; files: ChatFileAttachment[] } {
  const files: ChatFileAttachment[] = [];
  const remaining = message.split("\n").filter((line) => {
    const match = /^- \[.*\]\(\.\/(\.pi\/storage\/upload-[a-zA-Z0-9]+\/[^\s()]+)\)$/.exec(line);
    if (!match) return true;
    const isDir = match[1].endsWith("/");
    try {
      const segments = match[1].replace(/\/$/, "").split("/").map(decodeURIComponent);
      if (segments.slice(3).some((part) => !part || part === "." || part === ".." || /[\/\\\0]/.test(part))) return true;
      files.push({ path: segments.join("/"), isDir });
      return false;
    } catch { return true; }
  });
  const text = files.length ? remaining.join("\n").trimEnd().replace(/^\\!/, "!") : message;
  return { text, files: mergeChatFiles(files) };
}
