// Landing Page — entry point.
// All logic lives in ./src/* modules; this file only wires everything up.
import { eventSource, event_types } from "../../../../script.js";
import { extensionName, extensionFolderPath } from "./src/config.js";
import { loadSettings, onEnabledChange } from "./src/settings.js";
import { onChatChanged, updateLanding, onAltL } from "./src/landing.js";
import {
    onChatDeleted, onChatRenamed, onCharacterPageLoaded, onCharacterEdited,
} from "./src/refresh.js";

jQuery(async () => {
    console.log(`[${extensionName}] Loading...`);

    try {
        const settingsHtml = await $.get(`${extensionFolderPath}/example.html`);
        $("#extensions_settings2").append(settingsHtml);

        $("#landing_page_enabled").on("input", onEnabledChange);
        loadSettings();

        // Global shortcut: Alt+L toggles the landing page (both directions)
        document.addEventListener("keydown", onAltL);

        eventSource.on(event_types.CHAT_CHANGED, onChatChanged);

        // Keep the page current while a chat is open (it re-renders only when
        // the page is visible; opening/closing the chat is what shows/hides it).
        // No group-delete event exists in ST: those lists are re-read on show.
        if (event_types.CHAT_DELETED) {
            eventSource.on(event_types.CHAT_DELETED, onChatDeleted);
        }
        if (event_types.CHAT_RENAMED) {
            eventSource.on(event_types.CHAT_RENAMED, onChatRenamed);
        }
        if (event_types.CHARACTER_EDITED) {
            eventSource.on(event_types.CHARACTER_EDITED, onCharacterEdited);
        }
        // Character list loads after we do — refresh when it's ready, and after
        // any later reload (a character delete reloads it).
        if (event_types.CHARACTER_PAGE_LOADED) {
            eventSource.on(event_types.CHARACTER_PAGE_LOADED, () => {
                onCharacterPageLoaded();
                updateLanding();
            });
        }
        if (event_types.APP_READY) {
            eventSource.on(event_types.APP_READY, () => setTimeout(updateLanding, 100));
        }
        setTimeout(updateLanding, 1000);

        console.log(`[${extensionName}] ✅ Loaded successfully`);
    } catch (error) {
        console.error(`[${extensionName}] ❌ Failed to load:`, error);
    }
});
