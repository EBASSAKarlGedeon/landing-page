// Live refresh: the ONE place that decides when the landing page re-renders.
//
// Contract (agreed with the user — do not bypass it):
//   - Only a closed chat brings the landing page back. Nothing in here shows it.
//     While a chat is open the page is not in the DOM; events only drop the
//     cache, and the next show reloads from fresh data.
//   - Rendering happens only while the page is visible (ui.landingRoot).
//   - A burst of ST events is rendered ONCE: requests are debounced and run on
//     an animation frame (one delete can emit CHAT_DELETED per chat file, plus
//     CHARACTER_PAGE_LOADED).
//   - A deleted chat is gone. Deleting a chat is the user's own action, so its
//     card simply disappears: reload the list and paint what ST has.
import { extensionName, RENDER_DEBOUNCE_MS } from "./config.js";
import { ui } from "./state.js";
import { isChatOpen } from "./chatActions.js";
import { getChatData, invalidateChatData } from "./chatData.js";
import { renderMyChats } from "./myChats.js";
import { renderHero } from "./hero.js";
import { renderCharacterGrid } from "./characterGrid.js";
import { closeAllChatsModal, showAllChatsModal } from "./allChatsModal.js";
import { closeCharacterDetails } from "./characterDetails.js";

// "refresh" = reload the chat list, then re-render.
// "render"  = re-render from what is already loaded.
let pending = new Set();
let deadline = 0;
let frame = 0;
let timer = 0;
// A refresh awaits a request. Requests that arrive while it runs must not be
// dropped by a flush that has already cleared the queue, so they wait for it.
let running = false;

// ---------- rendering ----------

function renderAll() {
    const root = ui.landingRoot;
    if (!root) return; // not visible: nothing to paint (and nothing gets shown)
    const modalWasOpen = !!ui.allChatsModalRoot;
    // A live refresh must not reset sort/search/paging: the user may be in the
    // middle of them while another tab's change lands.
    renderCharacterGrid(root.querySelector("#stlp_characters"), { resetView: false });
    renderHero(root.querySelector("#stlp_hero"));
    renderMyChats(root.querySelector("#stlp_my_chats"));

    if (modalWasOpen) {
        // "All chats" is a plain list: rebuild it where it stands.
        closeAllChatsModal();
        showAllChatsModal();
    }
    // The details popup is sized by its content; re-rendering it would move it
    // under the pointer. Close it — one click re-opens it with fresh data.
    if (ui.characterDetailsRoot) closeCharacterDetails();
}

/** Re-read the chat list, then paint it. */
async function refreshChats() {
    invalidateChatData();
    await getChatData().catch(() => []);
    renderAll();
}

// ---------- scheduling ----------

function request(action, settledDelayMs = 0) {
    pending.add(action);
    const when = Date.now() + settledDelayMs;
    if (when > deadline) deadline = when;
    schedule();
}

function schedule() {
    if (frame || timer || running) return;
    if (!ui.landingRoot) {
        // Hidden: nothing to paint. The next show reloads from fresh data
        // (prepareLanding), so these requests are simply dropped.
        pending.clear();
        deadline = 0;
        return;
    }
    frame = requestAnimationFrame(() => { frame = 0; paint(); });
    const wait = Math.max(0, deadline - Date.now());
    if (wait > 0) timer = setTimeout(flush, wait);
}

function paint() {
    if (running) return; // the running refresh reschedules whatever arrived
    if (!ui.landingRoot) { pending.clear(); deadline = 0; return; }
    if (pending.has("refresh")) {
        pending.delete("refresh");
        pending.delete("render"); // the refresh re-renders everything
        running = true;
        void refreshChats()
            .catch(err => console.warn(`[${extensionName}] live refresh failed:`, err))
            .finally(() => {
                running = false;
                if (pending.size) schedule();
            });
    } else if (pending.has("render")) {
        pending.delete("render");
        renderAll();
    } else {
        pending.clear();
    }
}

function flush() {
    if (frame) cancelAnimationFrame(frame);
    if (timer) clearTimeout(timer);
    frame = timer = 0;
    deadline = 0;
    if (running || !pending.size) return;
    paint();
}

// ---------- handlers (wired in index.js) ----------

/**
 * CHAT_DELETED. `name` is the chat file name (without extension).
 * Nothing is rendered while a chat is open; the next show reloads the list.
 */
export function onChatDeleted() {
    invalidateChatData();
    if (isChatOpen()) return; // the page is not up: nothing to repaint
    // No CHAT_CHANGED follows a delete, so nothing else would trigger the
    // reload; the render then reads the list without that chat.
    request("refresh");
}

/**
 * CHAT_RENAMED ({ avatarId, groupId, oldFileName, newFileName }).
 * The .jsonl is renamed too, so the list has to be re-read to show the new name.
 */
export function onChatRenamed() {
    invalidateChatData();
    request("refresh", RENDER_DEBOUNCE_MS);
}

/**
 * CHARACTER_PAGE_LOADED. ST emits it after any character-list print, including
 * the one at the end of a character delete, which also removes that character's
 * chats — no event names those chats, so the list has to be re-read.
 */
export function onCharacterPageLoaded() {
    invalidateChatData();
    request("refresh", RENDER_DEBOUNCE_MS);
}

/** CHARACTER_EDITED: ST replaced the character object in the array. */
export function onCharacterEdited() {
    invalidateChatData();
    request("render", RENDER_DEBOUNCE_MS);
}

/** Called at the top of every landing show, before the first render. */
export function prepareLanding() {
    invalidateChatData();
    return getChatData();
}
