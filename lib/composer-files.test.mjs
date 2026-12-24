import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { splitChatFiles, withChatFiles } = await jiti.import("./composer-files.ts");
const { resolveLocalFileHref } = await jiti.import("./file-links.ts");
const { getDraft, setDraft, restoreDraftSubmission, rekeyDraft } = await jiti.import("./draft-store.ts");
const { sendDraft, queueDraft } = await jiti.import("./composer-send.ts");
const report = { path: ".pi/storage/upload-AbCdEf/report [one]#.pdf", isDir: false };
const folder = { path: ".pi/storage/upload-AbCdEf/my files", isDir: true };

test("sent files are readable links relative to the session cwd and round-trip as chips", () => {
  const message = withChatFiles("Review these", [report, folder]);
  const [reportHref] = [...message.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]);
  assert.equal(resolveLocalFileHref(reportHref, "/server/project"), `/server/project/${report.path}`);
  assert.deepEqual(splitChatFiles(message), { text: "Review these", files: [report, folder] });
  const ordinary = "- [elsewhere](./.pi/storage/upload-AbCdEf/%2E%2E/secret)";
  assert.deepEqual(splitChatFiles(ordinary), { text: ordinary, files: [] });
});

test("a draft can send or queue with only files", async () => {
  const sent = [];
  const cleared = [];
  const composer = { value: "", attachedImages: [], attachedReferencesRef: { current: [] },
    attachedFilesRef: { current: [report] }, runBuiltinCommand: async () => assert.fail("files are not a built-in"),
    clearInput: () => cleared.push(true), onSend: (message) => sent.push(message) };
  await sendDraft({ ...composer, isStreaming: false });
  queueDraft("followup", { ...composer, handleSend: () => assert.fail("files do not run shell"), onFollowUp: (message) => sent.push(message) });
  assert.deepEqual(cleared, [true, true]);
  assert.deepEqual(sent, [withChatFiles("", [report]), withChatFiles("", [report])]);
});

test("draft promotion and failed-send recovery keep files out of draft text", () => {
  setDraft("new:one:/project", { value: "", images: [], files: [report] });
  assert.deepEqual(rekeyDraft("new:one:/project", "session-one")?.files, [report]);
  const recovered = restoreDraftSubmission("session-one", withChatFiles("Read it", [folder]));
  assert.equal(recovered.value, "Read it");
  assert.deepEqual(getDraft("session-one")?.files, [folder, report]);
});
