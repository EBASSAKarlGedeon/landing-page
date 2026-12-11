// Behavioral tests for the chat-data layer and the live-refresh handlers.
// The real modules run against mocked SillyTavern globals, inside a scratch copy
// of the extension laid out at the URL ST serves it from, so every relative
// import resolves exactly as it does in the browser.
//
//   node tests/chat-data.mjs        (from the extension folder)
//
// The extension folder has no package.json, so ST never serves this file.
//
// Contract under test: a chat the server no longer lists is simply absent.
// There is no "deleted" card state to remember, so every scenario starts from a
// clean cache and asserts on what the page would render.
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(here, "..");

// <scratch>/scripts/extensions/third-party/landing-page, plus the two URL paths
// the extension imports from ST core, at every relative depth it uses.
const scratch = mkdtempSync(path.join(tmpdir(), "landing-page-test-"));
const served = path.join(scratch, "scripts", "extensions", "third-party", "landing-page");
cpSync(extDir, served, { recursive: true, filter: src => !src.includes(`${path.sep}tests`) });
rmSync(path.join(served, "tests"), { recursive: true, force: true });

const mocks = `
export const event_types = {
    APP_READY: "app_ready", CHAT_CHANGED: "chat_changed", CHAT_DELETED: "chat_deleted",
    CHAT_RENAMED: "chat_renamed",
    CHARACTER_EDITED: "character_edited", CHARACTER_PAGE_LOADED: "character_page_loaded",
    CHARACTER_DELETED: "character_deleted",
};
export const eventSource = { on() {}, emit() {}, makeFirst() {} };
export const saveSettingsDebounced = () => {};
export const getContext = () => globalThis.__ctx;
export const extension_settings = globalThis.__settings;
`;
for (const dir of [
    scratch,
    path.join(scratch, "scripts"),
    path.join(scratch, "scripts", "extensions"),
    path.join(scratch, "scripts", "extensions", "third-party"),
]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
    writeFileSync(path.join(dir, "script.js"), mocks);
    writeFileSync(path.join(dir, "extensions.js"), mocks);
}
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const base = pathToFileURL(served).href;
const results = [];
const ok = (name, cond, extra = "") => results.push(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  [" + extra + "]" : ""}`);
const names = list => list.map(e => e.chat.file_name).join(",");

const FILES = () => [
    { file_name: "A1.jsonl", avatar: "A.png", chat_items: 5, mes: "hi a", last_mes: "2026-01-03T00:00:00Z" },
    { file_name: "B1.jsonl", avatar: "B.png", chat_items: 2, mes: "hi b", last_mes: "2026-01-02T00:00:00Z" },
    { file_name: "C1.jsonl", avatar: "C.png", chat_items: 7, mes: "hi c", last_mes: "2026-01-01T00:00:00Z" },
];
const CHARACTERS = () => [
    { avatar: "A.png", name: "Alice", fav: "true", date_added: 300 },
    { avatar: "B.png", name: "Bob", fav: false, date_added: 100 },
    { avatar: "C.png", name: "Cara", fav: false, date_added: 200 },
];

let files = FILES();
let fetched = 0;
const deleteFile = name => { files = files.filter(f => f.file_name !== name); };
const rotate = name => {
    // A rename on the server: the file is gone under the old name.
    const old = files.find(f => f.file_name === name);
    if (old) files = files.map(f => f.file_name === name ? { ...f, file_name: "C1 renamed.jsonl" } : f);
};

globalThis.__settings = { "landing-page": { enabled: true, showTokens: true, defaultSort: "newest", tagFilter: {} } };
globalThis.__ctx = {
    characters: CHARACTERS(),
    groups: [],
    tags: [], tagMap: {}, chat: [],
    characterId: -1, groupId: null, chatId: undefined,
    getRequestHeaders: () => ({}), getThumbnailUrl: () => "",
    powerUserSettings: { favorites: ["A.png"] }, saveSettingsDebounced() {},
};
globalThis.fetch = async (url, init) => {
    if (url === "/api/chats/recent") {
        fetched++;
        const snapshot = files.slice();   // what the server had when it was asked
        return { ok: true, json: async () => snapshot };
    }
    return { ok: false };
};

const refresh = await import(base + "/src/refresh.js");
const chatData = await import(base + "/src/chatData.js");

async function fresh() {
    files = FILES();
    globalThis.__ctx.characters = CHARACTERS();
    globalThis.__ctx.characterId = -1;
    globalThis.__ctx.groupId = null;
    globalThis.__ctx.chatId = undefined;
    fetched = 0;
    chatData.invalidateChatData();
}

// ---- 1. one load per show, refetch after any invalidation -----------------
await fresh();
await refresh.prepareLanding();
ok("a show reuses the in-flight load", fetched === 1, `fetched=${fetched}`);
ok("all three chats are listed", (await chatData.getChatData()).length === 3);
ok("a cached read does not refetch", await (async () => { await chatData.getChatData(); return fetched === 1; })(), `fetched=${fetched}`);
chatData.invalidateChatData();
const afterInvalidate = await chatData.getChatData();
ok("an invalidation is never ignored",
    afterInvalidate.length === 3 && fetched === 2, `fetched=${fetched}`);

// ---- 2. a load that predates an invalidation is not adopted ---------------
await fresh();
const stale = chatData.getChatData();
while (fetched === 0) await new Promise(r => setTimeout(r, 0)); // the request is out
deleteFile("B1.jsonl");                                        // a delete lands meanwhile
chatData.invalidateChatData();
const current = await chatData.getChatData();
ok("the new load sees the delete", names(current) === "A1,C1", names(current));
ok("the stale load is not the cache", names(await chatData.getChatData()) === "A1,C1");
await stale.catch(() => {});

// ---- 3. opening a chat is a different scope (fresh list next show) --------
await fresh();
await chatData.getChatData();
globalThis.__ctx.characterId = 0;      // a chat is now open
globalThis.__ctx.chatId = 4;
await chatData.getChatData();
ok("opening a chat refetches instead of reusing the landing list", fetched === 2, `fetched=${fetched}`);
globalThis.__ctx.characterId = -1;
globalThis.__ctx.chatId = undefined;

// ---- 4. a deleted chat is simply not listed -------------------------------
await fresh();
const beforeDelete = await chatData.getChatData();
ok("the page starts with three chats", beforeDelete.length === 3);
deleteFile("C1.jsonl");
refresh.onChatDeleted("C1");
ok("the delete drops the cache at once", names(await chatData.getChatData()) === "A1,B1",
    names(await chatData.getChatData()));
ok("nothing about the deleted chat is remembered",
    (await chatData.getChatData()).every(e => !("got" in e) && !("missing" in e)));
ok("a later read does not resurrect it", names(await chatData.getChatData()) === "A1,B1");

// ---- 5. the same holds while a chat is open (page hidden) ----------------
await fresh();
await chatData.getChatData();
globalThis.__ctx.characterId = 0;
globalThis.__ctx.chatId = 2;
deleteFile("C1.jsonl");
refresh.onChatDeleted("C1");            // returns without scheduling a render
ok("a delete in a chat view does not render anything", fetched === 1, `fetched=${fetched}`);
globalThis.__ctx.characterId = -1;
globalThis.__ctx.chatId = undefined;
ok("the next show lists the chats without it", names(await refresh.prepareLanding()) === "A1,B1");

// ---- 6. a deleted character takes its chats with it ----------------------
await fresh();
await refresh.prepareLanding();
deleteFile("C1.jsonl");
globalThis.__ctx.characters = CHARACTERS().filter(c => c.avatar !== "C.png");
refresh.onChatDeleted("C1");            // ST emits one per chat file...
await refresh.onCharacterPageLoaded();  // ...then reprints the character list
const afterCharacterDelete = await chatData.getChatData();
ok("a deleted character leaves no chat behind",
    names(afterCharacterDelete) === "A1,B1", names(afterCharacterDelete));
ok("no entry refers to the missing character",
    afterCharacterDelete.every(e => e.character && e.character.avatar !== "C.png"));

// ---- 7. a renamed chat shows its new name --------------------------------
await fresh();
await chatData.getChatData();
rotate("C1.jsonl");
refresh.onChatRenamed({ avatarId: "C.png", groupId: null, oldFileName: "C1.jsonl", newFileName: "C1 renamed.jsonl" });
const renamed = await chatData.getChatData();
ok("the old name is gone", !renamed.some(e => e.chat.file_name === "C1"), names(renamed));
ok("the new name is listed", renamed.some(e => e.chat.file_name === "C1 renamed"), names(renamed));

// ---- 8. group chats need their group; orphans are skipped ----------------
await fresh();
files = [{ file_name: "G1.jsonl", group: "g1", chat_items: 3, mes: "hi g", last_mes: "2026-01-04T00:00:00Z" }];
globalThis.__ctx.groups = [{ id: "g1", name: "The Group" }];
ok("a group chat is listed when its group exists", names(await chatData.getChatData()) === "G1");
globalThis.__ctx.groups = [];
chatData.invalidateChatData();
ok("a group chat without its group is skipped", (await chatData.getChatData()).length === 0);

// ---- 9. the render-boundary invariant ------------------------------------
await fresh();
const [first] = await chatData.getChatData();
ok("a real entry is live", chatData.isChatLive(first) === true);
ok("null and partial entries are not live",
    chatData.isChatLive(null) === false &&
    chatData.isChatLive({}) === false &&
    chatData.isChatLive({ chat: { file_name: "x" } }) === false);

// ---- 10. re-showing the page starts from the server's list ---------------
await fresh();
deleteFile("A1.jsonl");
await refresh.prepareLanding();
ok("a show after a delete has no deleted chat",
    names(await chatData.getChatData()) === "B1,C1", names(await chatData.getChatData()));

console.log(results.join("\n"));
const failed = results.filter(r => r.startsWith("FAIL")).length;
console.log(failed ? `${failed} FAILED` : "ALL PASS");
process.exit(failed ? 1 : 0);
