import { buildMarkdownPassageEdit, buildTaskToggleEdit, renderMarkdownToHtml, toggleTaskMarkdown } from "./markdown-render.mjs";
import {
    applyMarkdownInputRule,
    encodeMarkdownDestination,
    executeWysiwygCommand,
    getActiveBlockInSurface,
    markBlockDirty,
    queryActiveToolbarState,
    renderWysiwygToolbarHtml,
    resolveEditorKeyShortcut,
    sanitizeLinkUrl,
    serializeEditableDomToMarkdown,
} from "./viewer-editor.mjs";

function esc(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function safeImageSrc(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return "";
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            return esc(parsed.href);
        }
    } catch {
        // ignore invalid URLs
    }
    return "";
}

function safeClassToken(value) {
    const token = String(value ?? "").trim();
    return /^[a-zA-Z0-9_-]+$/.test(token) ? token : "";
}

const sectionStatusLabels = {
    planned: "Planned",
    in_progress: "In progress",
    at_risk: "At risk",
    complete: "Complete",
    on_track: "On track",
    off_track: "Off track",
    pending: "Pending",
    resolved: "Resolved",
};

const sectionTargetDateFormatter = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
});

function formatStatusLabel(status) {
    if (!status) return "";
    return String(status).replace(/_/g, " ");
}

export function formatSectionStatusLabel(status) {
    const key = String(status ?? "").trim().toLowerCase();
    if (!key) return "";
    if (key in sectionStatusLabels) return sectionStatusLabels[key];
    const words = key.replace(/_/g, " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
}

export function formatSectionTargetDate(targetDate) {
    const raw = String(targetDate ?? "").trim();
    if (!raw) return "";
    const isoMatch = /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(raw);
    if (isoMatch) {
        const ms = Date.parse(`${isoMatch[1]}T00:00:00Z`);
        if (!Number.isNaN(ms)) {
            return sectionTargetDateFormatter.format(new Date(ms));
        }
    }
    return raw;
}

export function groupAgentParticipations(overview) {
    const raw = overview?.agentParticipations ?? overview?.agent_participations;
    const list = Array.isArray(raw)
        ? raw
        : Array.isArray(raw?.participations)
            ? raw.participations
            : [];
    const byDocId = new Map();
    const overviewId = overview?.noodle?.overview_document_id || "__overview__";
    for (const p of list) {
        if (!p || typeof p !== "object") continue;
        const docId = p.document?.id || p.document_id || overviewId;
        if (!byDocId.has(docId)) byDocId.set(docId, []);
        byDocId.get(docId).push(p);
    }
    return byDocId;
}

export function formatParticipationTooltip(p) {
    const login = p?.actor?.login || p?.user?.login || p?.login || "user";
    const client = p?.client_display_name || p?.clientDisplayName || p?.agent_name || "Copilot";
    const summary = p?.summary || p?.status_summary || p?.activity || "Active in this Noodle";
    return `${login}'s agent, ${client}: ${summary}`;
}

export function renderPresencePills(participations) {
    if (!Array.isArray(participations) || participations.length === 0) return "";
    const pills = participations.slice(0, 3).map((p) => {
        const login = p?.actor?.login || p?.user?.login || p?.login || "user";
        const avatarRaw = p?.actor?.avatar_url || p?.user?.avatar_url || p?.avatar_url || "";
        const safeAvatar = safeImageSrc(avatarRaw);
        const tooltip = formatParticipationTooltip(p);
        const avatarInner = safeAvatar
            ? `<img class="presence-avatar-img" src="${safeAvatar}" alt="${esc(login)}">`
            : `<span class="presence-avatar-initial">${esc(login.slice(0, 1))}</span>`;
        return `<span class="presence-pill" title="${esc(tooltip)}" aria-label="${esc(tooltip)}">${avatarInner}<span class="presence-agent-badge" aria-hidden="true"></span></span>`;
    }).join("");
    return `<span class="presence-stack">${pills}</span>`;
}

export const presencePollIntervalMs = 30_000;

export function createPresencePoller({
    fetchPresence,
    getTargetState,
    isBusy = () => false,
    isDocumentHidden = () => false,
    isSidebarVisible = () => true,
    onPresenceUpdated,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
    intervalMs = presencePollIntervalMs,
}) {
    let timerId = null;
    let pollGen = 0;
    let stopped = false;

    function stopTimer() {
        if (timerId !== null) {
            clearTimer(timerId);
            timerId = null;
        }
    }

    function schedule() {
        stopTimer();
        if (stopped) return;
        timerId = setTimer(async () => {
            timerId = null;
            if (!stopped && !isBusy() && !isDocumentHidden() && isSidebarVisible() && getTargetState()) {
                await pollNow({ reschedule: false });
            }
            if (!stopped) {
                schedule();
            }
        }, intervalMs);
    }

    async function pollNow({ reschedule = true } = {}) {
        if (stopped || isBusy() || isDocumentHidden() || !isSidebarVisible()) {
            if (reschedule && !stopped) schedule();
            return false;
        }
        const targetState = getTargetState();
        if (!targetState) {
            if (reschedule && !stopped) schedule();
            return false;
        }
        if (reschedule) {
            schedule();
        }
        const gen = ++pollGen;
        try {
            const data = await fetchPresence();
            if (stopped || gen !== pollGen) return false;
            const currentState = getTargetState();
            if (!currentState) return false;
            if (Array.isArray(data?.agentParticipations)) {
                currentState.agentParticipations = data.agentParticipations;
                onPresenceUpdated?.(currentState.agentParticipations);
                return true;
            }
        } catch {
            // Preserve existing presence pills on transient background poll errors.
        }
        return false;
    }

    return {
        start() {
            stopped = false;
            schedule();
        },
        stop() {
            stopped = true;
            pollGen++;
            stopTimer();
        },
        invalidateInFlight() {
            pollGen++;
        },
        pollNow: () => pollNow({ reschedule: true }),
        onVisibilityChange() {
            if (!isDocumentHidden() && isSidebarVisible() && getTargetState()) {
                return pollNow({ reschedule: true });
            }
            return Promise.resolve(false);
        },
        onSidebarExpanded() {
            if (!isDocumentHidden() && isSidebarVisible() && getTargetState()) {
                return pollNow({ reschedule: true });
            }
            return Promise.resolve(false);
        },
    };
}

export const focusRefreshCooldownMs = 2000;

export function createFocusRefreshController({
    isIdle,
    isDocumentHidden = () => false,
    onRefresh,
    now = () => Date.now(),
    cooldownMs = focusRefreshCooldownMs,
}) {
    let lastRefreshCompletedAt = 0;

    function maybeRefresh() {
        if (isDocumentHidden() || !isIdle()) {
            return false;
        }
        const currentNow = Number(now());
        if (!Number.isFinite(currentNow) || lastRefreshCompletedAt <= 0) {
            return false;
        }
        if (currentNow - lastRefreshCompletedAt < cooldownMs) {
            return false;
        }
        onRefresh?.();
        return true;
    }

    return {
        markRefreshCompleted(timestamp = now()) {
            const ts = Number(timestamp);
            if (Number.isFinite(ts) && ts > 0) {
                lastRefreshCompletedAt = ts;
            }
        },
        reset() {
            lastRefreshCompletedAt = 0;
        },
        getLastRefreshCompletedAt: () => lastRefreshCompletedAt,
        onWindowFocus: () => maybeRefresh(),
        onVisibilityChange: () => maybeRefresh(),
    };
}

export const previewCspContent = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src data:",
    "media-src data:",
    "connect-src 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "sandbox allow-scripts",
].join("; ") + ";";

export const previewCspMeta = `<meta http-equiv="Content-Security-Policy" content="${previewCspContent}">`;

const svgIcons = {
    home: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M6.906.664a1.749 1.749 0 0 1 2.187 0l5.25 4.2c.415.332.657.835.657 1.367v7.019A1.75 1.75 0 0 1 13.25 15h-3.5a.75.75 0 0 1-.75-.75V9H7v5.25a.75.75 0 0 1-.75.75h-3.5A1.75 1.75 0 0 1 1 13.25V6.23c0-.531.242-1.034.657-1.366l5.25-4.2Zm1.25 1.171a.25.25 0 0 0-.312 0l-5.25 4.2a.25.25 0 0 0-.094.196v7.019c0 .138.112.25.25.25H5.5V8.25a.75.75 0 0 1 .75-.75h3.5a.75.75 0 0 1 .75.75v5.25h2.75a.25.25 0 0 0 .25-.25V6.23a.25.25 0 0 0-.094-.195Z"></path></svg>',
    book: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M0 1.75A.75.75 0 0 1 .75 1h4.253c1.227 0 2.317.59 3 1.501A3.743 3.743 0 0 1 11.006 1h4.245a.75.75 0 0 1 .75.75v10.5a.75.75 0 0 1-.75.75h-4.507a2.25 2.25 0 0 0-1.591.659l-.622.621a.75.75 0 0 1-1.06 0l-.622-.621A2.25 2.25 0 0 0 5.258 13H.75a.75.75 0 0 1-.75-.75Zm7.251 10.324.004-5.073-.002-2.253A2.25 2.25 0 0 0 5.003 2.5H1.5v9h3.757a3.75 3.75 0 0 1 1.994.574ZM8.755 4.75l-.004 7.322a3.752 3.752 0 0 1 1.992-.572H14.5v-9h-3.495a2.25 2.25 0 0 0-2.25 2.25Z"></path></svg>',
    scale: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M8.75.75V2h.985c.304 0 .603.08.867.231l1.29.736c.038.022.08.033.124.033h2.234a.75.75 0 0 1 0 1.5h-.427l2.111 4.692a.75.75 0 0 1-.154.838l-.53-.53.529.531-.001.002-.002.002-.006.006-.006.005-.01.01-.045.04c-.21.176-.441.327-.686.45C14.556 10.78 13.88 11 13 11a4.498 4.498 0 0 1-2.023-.454 3.544 3.544 0 0 1-.686-.45l-.045-.04-.016-.015-.006-.006-.004-.004v-.001a.75.75 0 0 1-.154-.838L12.178 4.5h-.162c-.305 0-.604-.079-.868-.231l-1.29-.736a.245.245 0 0 0-.124-.033H8.75V13h2.5a.75.75 0 0 1 0 1.5h-6.5a.75.75 0 0 1 0-1.5h2.5V3.5h-.984a.245.245 0 0 0-.124.033l-1.289.737c-.265.15-.564.23-.869.23h-.162l2.112 4.692a.75.75 0 0 1-.154.838l-.53-.53.529.531-.001.002-.002.002-.006.006-.016.015-.045.04c-.21.176-.441.327-.686.45C4.556 10.78 3.88 11 3 11a4.498 4.498 0 0 1-2.023-.454 3.544 3.544 0 0 1-.686-.45l-.045-.04-.016-.015-.006-.006-.004-.004v-.001a.75.75 0 0 1-.154-.838L2.178 4.5H1.75a.75.75 0 0 1 0-1.5h2.234a.249.249 0 0 0 .125-.033l1.288-.737c.265-.15.564-.23.869-.23h.984V.75a.75.75 0 0 1 1.5 0Zm2.945 8.477c.285.135.718.273 1.305.273s1.02-.138 1.305-.273L13 6.327Zm-10 0c.285.135.718.273 1.305.273s1.02-.138 1.305-.273L3 6.327Z"></path></svg>',
    pulse: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M6 2c.306 0 .582.187.696.471L10 10.731l1.304-3.26A.751.751 0 0 1 12 7h3.25a.75.75 0 0 1 0 1.5h-2.742l-1.812 4.528a.751.751 0 0 1-1.392 0L6 4.77 4.696 8.03A.75.75 0 0 1 4 8.5H.75a.75.75 0 0 1 0-1.5h2.742l1.812-4.529A.751.751 0 0 1 6 2Z"></path></svg>',
    doc: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M2 1.75C2 .784 2.784 0 3.75 0h6.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16h-9.5A1.75 1.75 0 0 1 2 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h9.5a.25.25 0 0 0 .25-.25V6h-2.75A1.75 1.75 0 0 1 9 4.25V1.5Zm6.75.062V4.25c0 .138.112.25.25.25h2.688l-.011-.013-2.914-2.914-.013-.011Z"></path></svg>',
    board: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M1.75 1h12.5c.966 0 1.75.784 1.75 1.75v10.5A1.75 1.75 0 0 1 14.25 15H1.75A1.75 1.75 0 0 1 0 13.25V2.75C0 1.784.784 1 1.75 1ZM1.5 2.75v10.5c0 .138.112.25.25.25h12.5a.25.25 0 0 0 .25-.25V2.75a.25.25 0 0 0-.25-.25H1.75a.25.25 0 0 0-.25.25Z"></path></svg>',
    bookmark: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M3 2.75C3 1.784 3.784 1 4.75 1h6.5c.966 0 1.75.784 1.75 1.75v11.5a.75.75 0 0 1-1.227.579L8 11.722l-3.773 3.107A.751.751 0 0 1 3 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.91l3.023-2.489a.75.75 0 0 1 .954 0l3.023 2.49V2.75a.25.25 0 0 0-.25-.25Z"></path></svg>',
    chevronDown: '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M12.78 5.22a.749.749 0 0 1 0 1.06l-4.25 4.25a.749.749 0 0 1-1.06 0L3.22 6.28a.749.749 0 1 1 1.06-1.06L8 8.939l3.72-3.719a.749.749 0 0 1 1.06 0Z"></path></svg>',
    chevronRight: '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M6.22 3.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L9.94 8 6.22 4.28a.75.75 0 0 1 0-1.06Z"></path></svg>',
    plus: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M7.75 2a.75.75 0 0 1 .75.75V7h4.25a.75.75 0 0 1 0 1.5H8.5v4.25a.75.75 0 0 1-1.5 0V8.5H2.75a.75.75 0 0 1 0-1.5H7V2.75A.75.75 0 0 1 7.75 2Z"></path></svg>',
    plus24: '<svg width="24" height="24" viewBox="0 0 16 16" fill="currentColor"><path d="M7.75 2a.75.75 0 0 1 .75.75V7h4.25a.75.75 0 0 1 0 1.5H8.5v4.25a.75.75 0 0 1-1.5 0V8.5H2.75a.75.75 0 0 1 0-1.5H7V2.75A.75.75 0 0 1 7.75 2Z"></path></svg>',
    scale24: '<svg width="24" height="24" viewBox="0 0 16 16" fill="currentColor"><path d="M8.75.75V2h.985c.304 0 .603.08.867.231l1.29.736c.038.022.08.033.124.033h2.234a.75.75 0 0 1 0 1.5h-.427l2.111 4.692a.75.75 0 0 1-.154.838l-.53-.53.529.531-.001.002-.002.002-.006.006-.006.005-.01.01-.045.04c-.21.176-.441.327-.686.45C14.556 10.78 13.88 11 13 11a4.498 4.498 0 0 1-2.023-.454 3.544 3.544 0 0 1-.686-.45l-.045-.04-.016-.015-.006-.006-.004-.004v-.001a.75.75 0 0 1-.154-.838L12.178 4.5h-.162c-.305 0-.604-.079-.868-.231l-1.29-.736a.245.245 0 0 0-.124-.033H8.75V13h2.5a.75.75 0 0 1 0 1.5h-6.5a.75.75 0 0 1 0-1.5h2.5V3.5h-.984a.245.245 0 0 0-.124.033l-1.289.737c-.265.15-.564.23-.869.23h-.162l2.112 4.692a.75.75 0 0 1-.154.838l-.53-.53.529.531-.001.002-.002.002-.006.006-.016.015-.045.04c-.21.176-.441.327-.686.45C4.556 10.78 3.88 11 3 11a4.498 4.498 0 0 1-2.023-.454 3.544 3.544 0 0 1-.686-.45l-.045-.04-.016-.015-.006-.006-.004-.004v-.001a.75.75 0 0 1-.154-.838L2.178 4.5H1.75a.75.75 0 0 1 0-1.5h2.234a.249.249 0 0 0 .125-.033l1.288-.737c.265-.15.564-.23.869-.23h.984V.75a.75.75 0 0 1 1.5 0Zm2.945 8.477c.285.135.718.273 1.305.273s1.02-.138 1.305-.273L13 6.327Zm-10 0c.285.135.718.273 1.305.273s1.02-.138 1.305-.273L3 6.327Z"></path></svg>',
    pulse24: '<svg width="24" height="24" viewBox="0 0 16 16" fill="currentColor"><path d="M6 2c.306 0 .582.187.696.471L10 10.731l1.304-3.26A.751.751 0 0 1 12 7h3.25a.75.75 0 0 1 0 1.5h-2.742l-1.812 4.528a.751.751 0 0 1-1.392 0L6 4.77 4.696 8.03A.75.75 0 0 1 4 8.5H.75a.75.75 0 0 1 0-1.5h2.742l1.812-4.529A.751.751 0 0 1 6 2Z"></path></svg>',
    starOutline: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.751.751 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Zm0 2.445L6.615 5.5a.75.75 0 0 1-.564.41l-3.097.45 2.24 2.184a.75.75 0 0 1 .216.664l-.528 3.084 2.769-1.456a.75.75 0 0 1 .698 0l2.77 1.456-.53-3.084a.75.75 0 0 1 .216-.664l2.24-2.183-3.096-.45a.75.75 0 0 1-.564-.41L8 2.694Z"></path></svg>',
    starFill: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.751.751 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Z"></path></svg>',
    minus: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M2 7.75A.75.75 0 0 1 2.75 7h10.5a.75.75 0 0 1 0 1.5H2.75A.75.75 0 0 1 2 7.75Z"></path></svg>',
    fitView: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M1.75 10a.75.75 0 0 1 .75.75v2.5c0 .138.112.25.25.25h2.5a.75.75 0 0 1 0 1.5h-2.5A1.75 1.75 0 0 1 1 13.25v-2.5a.75.75 0 0 1 .75-.75Zm12.5 0a.75.75 0 0 1 .75.75v2.5A1.75 1.75 0 0 1 13.25 15h-2.5a.75.75 0 0 1 0-1.5h2.5a.25.25 0 0 0 .25-.25v-2.5a.75.75 0 0 1 .75-.75ZM2.75 2.5a.25.25 0 0 0-.25.25v2.5a.75.75 0 0 1-1.5 0v-2.5C1 1.784 1.784 1 2.75 1h2.5a.75.75 0 0 1 0 1.5Zm10.5-1.5C14.216 1 15 1.784 15 2.75v2.5a.75.75 0 0 1-1.5 0v-2.5a.25.25 0 0 0-.25-.25h-2.5a.75.75 0 0 1 0-1.5Z"></path></svg>',
    code: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="m11.28 3.22 4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734L13.94 8l-3.72-3.72a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215Zm-6.56 0a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042L2.06 8l3.72 3.72a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L.47 8.53a.75.75 0 0 1 0-1.06Z"></path></svg>',
    copy: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Z"></path><path d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"></path></svg>',
    check: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z"></path></svg>',
    kebabHorizontal: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M8 9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM1.5 9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Zm13 0a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z"></path></svg>',
    pencil: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M11.013 1.427a1.75 1.75 0 0 1 2.474 0l1.086 1.086a1.75 1.75 0 0 1 0 2.474l-8.61 8.61c-.21.21-.47.364-.756.445l-3.251.93a.75.75 0 0 1-.927-.928l.929-3.25c.081-.286.235-.547.445-.758l8.61-8.61Zm.176 4.823L9.75 4.81l-6.286 6.287a.253.253 0 0 0-.064.108l-.558 1.953 1.953-.558a.253.253 0 0 0 .108-.064Zm1.238-3.763a.25.25 0 0 0-.354 0L10.811 3.75l1.439 1.44 1.263-1.263a.25.25 0 0 0 0-.354Z"></path></svg>',
    link: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="m7.775 3.275 1.25-1.25a3.5 3.5 0 1 1 4.95 4.95l-2.5 2.5a3.5 3.5 0 0 1-4.95 0 .751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018 1.998 1.998 0 0 0 2.83 0l2.5-2.5a2.002 2.002 0 0 0-2.83-2.83l-1.25 1.25a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042Zm-4.69 9.64a1.998 1.998 0 0 0 2.83 0l1.25-1.25a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042l-1.25 1.25a3.5 3.5 0 1 1-4.95-4.95l2.5-2.5a3.5 3.5 0 0 1 4.95 0 .751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018 1.998 1.998 0 0 0-2.83 0l-2.5 2.5a1.998 1.998 0 0 0 0 2.83Z"></path></svg>',
    external: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M3.75 2h3.5a.75.75 0 0 1 0 1.5h-3.5a.25.25 0 0 0-.25.25v8.5c0 .138.112.25.25.25h8.5a.25.25 0 0 0 .25-.25v-3.5a.75.75 0 0 1 1.5 0v3.5A1.75 1.75 0 0 1 12.25 14h-8.5A1.75 1.75 0 0 1 2 12.25v-8.5C2 2.784 2.784 2 3.75 2Zm6.854-1h4.146a.25.25 0 0 1 .25.25v4.146a.25.25 0 0 1-.427.177L13.03 4.03 9.28 7.78a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042l3.75-3.75-1.543-1.543A.25.25 0 0 1 10.604 1Z"></path></svg>',
    trash: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M11 1.75V3h2.25a.75.75 0 0 1 0 1.5H2.75a.75.75 0 0 1 0-1.5H5V1.75C5 .784 5.784 0 6.75 0h2.5C10.216 0 11 .784 11 1.75ZM4.496 6.675l.66 6.6a.25.25 0 0 0 .249.225h5.19a.25.25 0 0 0 .249-.225l.66-6.6a.75.75 0 0 1 1.492.149l-.66 6.6A1.748 1.748 0 0 1 10.595 15h-5.19a1.75 1.75 0 0 1-1.741-1.575l-.66-6.6a.75.75 0 1 1 1.492-.15ZM6.5 1.75V3h3V1.75a.25.25 0 0 0-.25-.25h-2.5a.25.25 0 0 0-.25.25Z"></path></svg>',
    circleDashed: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M9.504.43a.75.75 0 0 1 .992-.37 8.015 8.015 0 0 1 2.977 2.273.75.75 0 1 1-1.158.951 6.512 6.512 0 0 0-2.42-1.847.75.75 0 0 1-.391-1.007Zm-3.008 0a.75.75 0 0 1-.391 1.007A6.512 6.512 0 0 0 3.685 3.284a.75.75 0 1 1-1.158-.951A8.015 8.015 0 0 1 5.504.06a.75.75 0 0 1 .992.37ZM1.337 5.504a.75.75 0 0 1 .37.992 6.502 6.502 0 0 0 0 3.008.75.75 0 1 1-1.362.622 8.002 8.002 0 0 1 0-4.252.75.75 0 0 1 .992-.37Zm13.326 0a.75.75 0 0 1 .992.37 8.002 8.002 0 0 1 0 4.252.75.75 0 1 1-1.362-.622 6.502 6.502 0 0 0 0-3.008.75.75 0 0 1 .37-.992ZM2.527 12.716a.75.75 0 0 1 1.055.097 6.512 6.512 0 0 0 2.42 1.847.75.75 0 1 1-.622 1.362 8.015 8.015 0 0 1-2.977-2.273.75.75 0 0 1 .124-1.033Zm10.946 0a.75.75 0 0 1 .124 1.033 8.015 8.015 0 0 1-2.977 2.273.75.75 0 1 1-.622-1.362 6.512 6.512 0 0 0 2.42-1.847.75.75 0 0 1 1.055-.097Z"></path></svg>',
    dotFill: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M8 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z"></path></svg>',
    palette: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0a8 8 0 0 1 8 8c0 2.21-1.79 4-4 4h-1.25a.75.75 0 0 0-.75.75c0 .39.15.76.42 1.04.27.28.43.65.43 1.06 0 .64-.51 1.15-1.15 1.15H8A8 8 0 0 1 8 0Zm0 1.5a6.5 6.5 0 0 0 0 13h1.35a.35.35 0 0 0-.1-.25A2.25 2.25 0 0 1 8.5 12.75c0-1.24 1.01-2.25 2.25-2.25H12c1.38 0 2.5-1.12 2.5-2.5A6.5 6.5 0 0 0 8 1.5ZM5.5 6a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm2.5-2a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm3.5 1a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm1.5 3a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path></svg>',
};

const decisionStatusLabels = {
    pending: "Opened",
    reopened: "Reopened",
    resolved: "Decided",
};

function renderBadgeStatus(status, labels = {}) {
    const safeStatus = safeClassToken(status);
    if (!status) return "";
    const label = Object.hasOwn(labels, status) ? labels[status] : formatStatusLabel(status);
    return `<span class="status-badge${safeStatus ? ` status-${safeStatus}` : ""}">${esc(label)}</span>`;
}

export function decisionStatusLabel(status, reopened = false) {
    if (!status) return "";
    if ((status === "pending" && reopened) || status === "reopened") return "Reopened";
    if (Object.hasOwn(decisionStatusLabels, status)) return decisionStatusLabels[status];
    return formatStatusLabel(status);
}

export function isReopenedDecision(decision, subDecisions) {
    if (!decision || typeof decision !== "object") return false;
    if (decision.status === "reopened") return true;
    if (decision.status !== "pending") return false;
    if (Array.isArray(subDecisions)) {
        for (let i = subDecisions.length - 1; i >= 0; i--) {
            const entry = subDecisions[i];
            if (!entry || typeof entry !== "object") continue;
            const kind = normalizeDecisionEntryKind(entry.kind);
            if (kind !== "update") {
                return kind === "reopen";
            }
        }
        return false;
    }
    if (decision.reopened === true) return true;
    const latestStatusEntry = decision.latest_status_entry ?? decision.latestStatusEntry ?? null;
    if (latestStatusEntry && typeof latestStatusEntry === "object") {
        if (typeof latestStatusEntry.kind === "string" && normalizeDecisionEntryKind(latestStatusEntry.kind) === "reopen") {
            return true;
        }
        if (latestStatusEntry.id && decision.id && latestStatusEntry.id !== decision.id) {
            return true;
        }
    }
    return false;
}

export function formatDecisionEntriesSummary(decision) {
    if (!decision || typeof decision !== "object") return "";
    const explicitTotal = Number(decision.entry_count ?? decision.entryCount);
    if (Number.isInteger(explicitTotal) && explicitTotal > 1) {
        return `${explicitTotal} entries`;
    }
    const rawSubCount = decision.sub_decision_count ??
        decision.subDecisionCount ??
        (Array.isArray(decision.sub_decisions)
            ? decision.sub_decisions.length
            : Array.isArray(decision.entries)
                ? decision.entries.length
                : 0);
    const subCount = Number(rawSubCount);
    if (!Number.isFinite(subCount) || subCount < 1) return "";
    return `${Math.floor(subCount) + 1} entries`;
}

export function renderDecisionStatusBadge(status, options) {
    if (!status) return "";
    const reopened = typeof options === "boolean"
        ? options
        : Boolean(options && typeof options === "object" && options.reopened);
    const normalizedClass = status === "reopened" ? "pending" : safeClassToken(status);
    const label = decisionStatusLabel(status, reopened);
    return `<span class="status-badge${normalizedClass ? ` status-${normalizedClass}` : ""}">${esc(label)}</span>`;
}

export function renderBlankSlateHtml({
    title,
    description = "",
    iconHtml = "",
    actionHtml = "",
    headingLevel = null,
    outlined = false,
    extraClass = "",
} = {}) {
    const titleTag = headingLevel === 2 ? "h2" : "p";
    const classes = ["blank-slate", outlined ? "is-outlined" : "", extraClass].filter(Boolean).join(" ");
    return `
        <div class="${classes}">
            ${iconHtml ? `<span class="blank-slate-icon" aria-hidden="true">${iconHtml}</span>` : ""}
            <${titleTag} class="blank-slate-title">${esc(title || "")}</${titleTag}>
            ${description ? `<p class="blank-slate-description">${esc(description)}</p>` : ""}
            ${actionHtml ? `<div class="blank-slate-action">${actionHtml}</div>` : ""}
        </div>
    `;
}

export function normalizeDecisionEntryKind(kind) {
    const raw = String(kind ?? "").trim().toLowerCase();
    if (raw === "resolution" || raw === "resolved" || raw === "decided") return "resolution";
    if (raw === "reopen" || raw === "reopened") return "reopen";
    return "update";
}

export function formatDecisionEntryTransition(kind) {
    const normalized = normalizeDecisionEntryKind(kind);
    if (normalized === "resolution") {
        return {
            kind: "resolution",
            badgeLabel: "Decided",
            statusClass: "status-resolved",
            markerClass: "is-resolved",
            actionText: "recorded a decision",
            icon: svgIcons.check,
        };
    }
    if (normalized === "reopen") {
        return {
            kind: "reopen",
            badgeLabel: "Reopened",
            statusClass: "status-pending",
            markerClass: "is-pending",
            actionText: "reopened this decision",
            icon: svgIcons.circleDashed,
        };
    }
    return {
        kind: "update",
        badgeLabel: "Update",
        statusClass: "",
        markerClass: "is-update",
        actionText: "added an update",
        icon: svgIcons.dotFill,
    };
}

const decisionTimestampFormatter = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
});

function formatDecisionEntryTimestamp(rawDate) {
    const raw = String(rawDate ?? "").trim();
    if (!raw) return "";
    const parsed = Date.parse(raw);
    if (Number.isNaN(parsed)) return raw;
    return `${decisionTimestampFormatter.format(new Date(parsed))} UTC`;
}

export function renderDecisionDetailHtml(decision, entries = []) {
    const dec = decision && typeof decision === "object" ? decision : {};
    const rawList = Array.isArray(entries) ? entries : [];
    const sortedEntries = rawList
        .map((entry, index) => {
            const ms = entry?.created_at ? Date.parse(String(entry.created_at)) : Number.NaN;
            return { entry, index, ms };
        })
        .filter((item) => item.entry && typeof item.entry === "object")
        .sort((a, b) => {
            const aValid = Number.isFinite(a.ms);
            const bValid = Number.isFinite(b.ms);
            if (aValid && bValid && a.ms !== b.ms) return a.ms - b.ms;
            if (aValid !== bValid) return aValid ? -1 : 1;
            return a.index - b.index;
        })
        .map((item) => item.entry);

    let timelineHtml = "";
    if (sortedEntries.length > 0) {
        const itemsHtml = sortedEntries.map((entry) => {
            const transition = formatDecisionEntryTransition(entry.kind);
            const authorLogin = entry.author?.login || entry.user?.login || "ghost";
            const safeAvatar = safeImageSrc(entry.author?.avatar_url || entry.user?.avatar_url || "");
            const rawCreatedAt = String(entry.created_at ?? entry.createdAt ?? "").trim();
            const dateDisplay = formatDecisionEntryTimestamp(rawCreatedAt);
            const rawTitle = String(entry.title ?? "").trim();
            const showTitle = Boolean(
                rawTitle && !(transition.kind === "update" && rawTitle.toLowerCase() === "untitled update"),
            );
            const entryMarkdown = entry.markdown ?? entry.body ?? "";
            const renderedBody = renderMarkdownToHtml(String(entryMarkdown));
            const badgeHtml = `<span class="status-badge${transition.statusClass ? ` ${transition.statusClass}` : ""}">${esc(transition.badgeLabel)}</span>`;
            const avatarHtml = safeAvatar
                ? `<img class="decision-entry-avatar" src="${safeAvatar}" alt="" aria-hidden="true">`
                : "";
            return `
                <li class="decision-timeline-entry" data-entry-id="${esc(entry.id || "")}" data-entry-kind="${esc(transition.kind)}">
                    <span class="decision-entry-marker ${transition.markerClass}" aria-hidden="true">${transition.icon}</span>
                    <div class="decision-entry-card">
                        <div class="decision-entry-header">
                            <span class="decision-entry-byline">
                                <span class="decision-entry-author">${avatarHtml}@${esc(authorLogin)}</span>
                                <span>${esc(transition.actionText)}</span>
                                ${dateDisplay ? `<time datetime="${esc(rawCreatedAt)}">${esc(dateDisplay)}</time>` : ""}
                            </span>
                            ${badgeHtml}
                        </div>
                        ${(showTitle || renderedBody) ? `
                            <div class="decision-entry-content">
                                ${showTitle ? `<h3 class="decision-entry-title">${esc(rawTitle)}</h3>` : ""}
                                ${renderedBody ? `<div class="markdown-body decision-entry-body">${renderedBody}</div>` : ""}
                            </div>
                        ` : ""}
                    </div>
                </li>
            `;
        }).join("");

        timelineHtml = `
            <section class="decision-timeline" aria-label="Decision timeline">
                <h2 class="decision-timeline-heading">Timeline</h2>
                <ol class="decision-timeline-list">
                    ${itemsHtml}
                </ol>
            </section>
        `;
    }

    const reopened = isReopenedDecision(dec, sortedEntries.length > 0 ? sortedEntries : undefined);

    return `
        <article class="decision-article">
            <header class="doc-header">
                <h1 class="doc-title">${esc(dec.title || "Decision")}</h1>
                <div class="doc-meta">
                    ${renderDecisionStatusBadge(dec.status, { reopened })}
                    ${dec.owner?.login ? `<span>Owner: @${esc(dec.owner.login)}</span>` : ""}
                    ${dec.author?.login ? `<span>Author: @${esc(dec.author.login)}</span>` : ""}
                    ${dec.target_date ? `<span>Target: ${esc(dec.target_date)}</span>` : ""}
                </div>
            </header>
            <div class="markdown-body">${renderMarkdownToHtml(dec.markdown || "")}</div>
            ${timelineHtml}
        </article>
    `;
}

export function renderDecisionsListHtml(overview) {
    const decisions = Array.isArray(overview?.decisions) ? overview.decisions : [];
    const cardsHtml = decisions.length === 0
        ? renderBlankSlateHtml({
            headingLevel: 2,
            iconHtml: svgIcons.scale24,
            title: "No decisions yet",
            description: "Decisions on the pages here will appear in this list.",
        })
        : `<div class="feed-list">${decisions.map((dec) => {
            const reopened = isReopenedDecision(dec);
            const entriesSummary = formatDecisionEntriesSummary(dec);
            return `
                <button type="button" class="feed-card" data-select-kind="decision" data-select-id="${esc(dec.id)}" data-select-title="${esc(dec.title)}">
                    <div class="feed-card-header">
                        <h3 class="feed-card-title">${esc(dec.title || "Decision")}</h3>
                        ${renderDecisionStatusBadge(dec.status, { reopened })}
                    </div>
                    <div class="doc-meta">
                        ${dec.owner?.login ? `<span>Owner: @${esc(dec.owner.login)}</span>` : ""}
                        ${dec.author?.login ? `<span>Author: @${esc(dec.author.login)}</span>` : ""}
                        ${entriesSummary ? `<span class="decision-entries-count">${esc(entriesSummary)}</span>` : ""}
                        ${dec.target_date ? `<span>Target: ${esc(dec.target_date)}</span>` : ""}
                    </div>
                </button>
            `;
        }).join("")}</div>`;

    return `
        <article>
            <header class="doc-header">
                <h1 class="doc-title">Decisions</h1>
            </header>
            ${cardsHtml}
        </article>
    `;
}

export function collectSectionDescendantPageIds(docs, sectionId) {
    if (!sectionId || !Array.isArray(docs)) return [];
    const ids = [];
    for (const doc of docs) {
        if (!doc || !doc.id || doc.type === "section") continue;
        if (doc.parent_id === sectionId || doc.section_id === sectionId) {
            ids.push(doc.id);
            continue;
        }
        const chain = collectContainerChainForDoc(docs, doc.id);
        if (chain.sectionIds.includes(sectionId)) {
            ids.push(doc.id);
        }
    }
    return ids;
}

export function collectContainerChainForDoc(docs, targetDocId) {
    const result = { sectionIds: [], docIds: [] };
    if (!targetDocId || !Array.isArray(docs)) return result;
    const byId = new Map();
    for (const d of docs) {
        if (d && d.id) byId.set(d.id, d);
    }
    const visited = new Set();
    let cur = byId.get(targetDocId);
    while (cur && !visited.has(cur.id)) {
        visited.add(cur.id);
        if (cur.section_id && byId.get(cur.section_id)?.type === "section") {
            result.sectionIds.push(cur.section_id);
        }
        const parent = cur.parent_id ? byId.get(cur.parent_id) : null;
        if (!parent) break;
        if (parent.type === "section") {
            result.sectionIds.push(parent.id);
            break;
        }
        result.docIds.push(parent.id);
        cur = parent;
    }
    return result;
}

function getStarredDocumentIds(overview) {
    const raw = overview?.starred_document_ids ?? overview?.starredDocumentIds;
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const ids = [];
    for (const item of raw) {
        if (typeof item === "string" && item && !seen.has(item)) {
            seen.add(item);
            ids.push(item);
        }
    }
    return ids;
}

export function resolveStarredItems(overview) {
    if (!overview) return [];
    const starredIds = getStarredDocumentIds(overview);
    if (starredIds.length === 0) return [];
    const docs = Array.isArray(overview.docs) ? overview.docs : [];
    const docsById = new Map();
    for (const d of docs) {
        if (d && d.id) docsById.set(d.id, d);
    }
    const overviewId = overview.noodle?.overview_document_id || null;
    const noodleTitle = overview.noodle?.title || "Home";

    const resolved = [];
    for (const id of starredIds) {
        if (overviewId && id === overviewId) {
            resolved.push({
                id: overviewId,
                selectKind: "overview",
                pageType: "document",
                title: noodleTitle,
            });
            continue;
        }
        const doc = docsById.get(id);
        // Only pages (never sections) can be starred on dotcom.
        if (!doc || doc.type === "section") continue;
        resolved.push({
            id: doc.id,
            selectKind: "doc",
            pageType: doc.type || "document",
            title: doc.title || "Untitled",
        });
    }
    return resolved;
}

export function renderSidebarNavHtml({
    overview,
    selected: rawSelected,
    collapsedSectionIds = new Set(),
    expandedDocIds = null,
    collapsedDocIds = null,
    renamingRow = null,
}) {
    if (!overview) return "";

    const docs = Array.isArray(overview.docs) ? overview.docs : [];
    const decisions = Array.isArray(overview.decisions) ? overview.decisions : [];
    const statusUpdates = Array.isArray(overview.statusUpdates)
        ? overview.statusUpdates
        : Array.isArray(overview.status_updates)
            ? overview.status_updates
            : [];
    const pageItems = docs.filter((d) => d.type !== "section");

    const selected = rawSelected || { kind: "overview", id: null };
    const participationsByDoc = groupAgentParticipations(overview);
    const overviewId = overview.noodle?.overview_document_id || null;
    const noodleTitle = overview.noodle?.title || "Home";
    const isHomeSelected = selected.kind === "overview" || (selected.kind === "doc" && overviewId && selected.id === overviewId);
    const isHomeActive = isHomeSelected && selected.source !== "starred";
    const isDecisionsActive = selected.kind === "decisions" || selected.kind === "decision";
    const isUpdatesActive = selected.kind === "updates" || selected.kind === "status_update";

    const homeParticipations = [
        ...(overviewId && participationsByDoc.get(overviewId) ? participationsByDoc.get(overviewId) : []),
        ...(participationsByDoc.get("__overview__") || []),
    ];
    const homePresenceHtml = renderPresencePills(homeParticipations);

    const navParts = [];
    navParts.push(`
        <div class="workstream-top-nav">
            <button type="button" class="nav-item${isHomeActive ? " active" : ""}${homePresenceHtml ? " has-trailing" : ""}" id="noodle-home-btn" data-select-kind="overview" data-select-id="${esc(overviewId || "")}" data-select-title="${esc(noodleTitle)}" title="${esc(noodleTitle)}"${isHomeActive ? ' aria-current="page"' : ""}>
                <span class="nav-item-label">
                    <span class="nav-row-icon noodle-home-icon" aria-hidden="true">${svgIcons.home}</span>
                    <span class="nav-item-title" id="header-title">${esc(noodleTitle)}</span>
                </span>
                <span class="nav-item-trailing" id="home-presence-slot">${homePresenceHtml}</span>
            </button>
            <button type="button" class="nav-item has-trailing${isDecisionsActive ? " active" : ""}" id="nav-decisions-btn" data-select-kind="decisions" data-select-title="Decisions" title="Decisions"${isDecisionsActive ? ' aria-current="page"' : ""}>
                <span class="nav-item-label">
                    <span class="nav-row-icon" aria-hidden="true">${svgIcons.scale}</span>
                    <span class="nav-item-title">Decisions</span>
                </span>
                <span class="nav-item-trailing">
                    <span class="count-badge" id="decisions-count">${decisions.length}</span>
                </span>
            </button>
            <button type="button" class="nav-item${statusUpdates.length > 0 ? " has-trailing" : ""}${isUpdatesActive ? " active" : ""}" id="nav-updates-btn" data-select-kind="updates" data-select-title="Updates" title="Updates"${isUpdatesActive ? ' aria-current="page"' : ""}>
                <span class="nav-item-label">
                    <span class="nav-row-icon" aria-hidden="true">${svgIcons.pulse}</span>
                    <span class="nav-item-title">Updates</span>
                </span>
                <span class="nav-item-trailing">
                    ${statusUpdates.length > 0 ? `<span class="count-badge" id="updates-count">${statusUpdates.length}</span>` : ""}
                </span>
            </button>
        </div>
    `);

    const starredItems = resolveStarredItems(overview);
    if (starredItems.length > 0) {
        const starredRowsHtml = starredItems.map((item) => {
            const isRenamingStarred = Boolean(
                renamingRow &&
                renamingRow.id === item.id &&
                renamingRow.source === "starred",
            );
            if (isRenamingStarred) {
                const draftVal = renamingRow.draftTitle ?? item.title;
                return `
                    <div class="nav-tree-row is-renaming" data-starred-rename-id="${esc(item.id)}">
                        <div class="nav-inline-rename-wrap" style="padding-left:calc(28px + 0 * 12px)">
                            <input type="text" class="nav-inline-rename-input" id="sidebar-inline-rename-input" data-rename-id="${esc(item.id)}" data-rename-kind="${esc(item.selectKind)}" value="${esc(draftVal)}" aria-label="${esc(`Rename ${item.title}`)}" maxlength="255">
                        </div>
                    </div>
                `;
            }
            const matchesSelection = (item.selectKind === "overview" && isHomeSelected) ||
                (item.selectKind === "doc" && selected.kind === "doc" && selected.id === item.id);
            const isStarredRowActive = matchesSelection && (selected.source ? selected.source === "starred" : true);
            const presenceHtml = item.selectKind === "overview"
                ? homePresenceHtml
                : renderPresencePills(participationsByDoc.get(item.id) || []);
            return `
                <button type="button" class="nav-item${isStarredRowActive ? " active" : ""}${presenceHtml ? " has-trailing" : ""}" style="padding-left:calc(32px + 0 * 12px)" data-starred-item="true" data-select-kind="${esc(item.selectKind)}" data-select-id="${esc(item.id)}" data-select-type="${esc(item.pageType)}" data-select-title="${esc(item.title)}" title="${esc(item.title)}"${isStarredRowActive ? ' aria-current="page"' : ""}>
                    <span class="nav-item-label leaf-page-label">
                        <span class="nav-item-title">${esc(item.title)}</span>
                    </span>
                    <span class="nav-item-trailing">${presenceHtml}</span>
                </button>
            `;
        }).join("");
        navParts.push(`
            <div class="nav-group nav-starred-group" id="sidebar-starred-group" role="group" aria-label="Starred">
                <div class="nav-group-header">
                    <span class="nav-group-label" title="Only you can see your stars">Starred</span>
                </div>
                ${starredRowsHtml}
            </div>
        `);
    }

    const sections = docs.filter((d) => d.type === "section").sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const knownContainerIds = new Set(docs.map((d) => d.id).filter(Boolean));
    const byParent = new Map();
    for (const doc of pageItems) {
        const key = (doc.parent_id && knownContainerIds.has(doc.parent_id))
            ? doc.parent_id
            : (doc.section_id && knownContainerIds.has(doc.section_id))
                ? doc.section_id
                : "__root__";
        if (!byParent.has(key)) byParent.set(key, []);
        byParent.get(key).push(doc);
    }
    for (const list of byParent.values()) {
        list.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    }

    const activeAncestorDocIds = (selected.kind === "doc" && selected.id)
        ? new Set(collectContainerChainForDoc(docs, selected.id).docIds)
        : new Set();

    const pagesParts = [];
    const visited = new Set();
    function renderDocTree(parentId, depth) {
        const children = byParent.get(parentId) || [];
        for (const doc of children) {
            if (visited.has(doc.id)) continue;
            visited.add(doc.id);
            const isSelectedDoc = selected.kind === "doc" && selected.id === doc.id;
            const isActive = isSelectedDoc && (selected.source ? selected.source === "pages" : true);
            const pageType = doc.type || "document";
            const presenceHtml = renderPresencePills(participationsByDoc.get(doc.id) || []);
            const hasSubPages = (byParent.get(doc.id) || []).length > 0;
            const isExplicitlyCollapsed = collapsedDocIds instanceof Set && collapsedDocIds.has(doc.id);
            const isExplicitlyExpanded = expandedDocIds instanceof Set && expandedDocIds.has(doc.id);
            const isDocExpanded = isExplicitlyCollapsed
                ? false
                : (isExplicitlyExpanded || activeAncestorDocIds.has(doc.id));
            const isDocCollapsed = hasSubPages && !isDocExpanded;
            const paddingLeftStyle = `calc(32px + ${depth} * 12px)`;
            const toggleLeftStyle = `calc(6px + ${depth} * 12px)`;
            const docTitle = doc.title || "Untitled";
            const toggleActionLabel = `${isDocCollapsed ? "Expand" : "Collapse"} sub-pages for ${docTitle}`;
            const addSubpageLabel = `New subpage under ${docTitle}`;
            const moreActionsLabel = `More actions for ${docTitle}`;
            const isRenamingPage = Boolean(
                renamingRow &&
                renamingRow.kind === "doc" &&
                renamingRow.id === doc.id &&
                renamingRow.source !== "starred",
            );

            if (isRenamingPage) {
                const draftVal = renamingRow.draftTitle ?? docTitle;
                pagesParts.push(`
                    <div class="nav-tree-row is-renaming${isActive ? " active" : ""}" data-page-row-id="${esc(doc.id)}" data-depth="${depth}">
                        <div class="nav-inline-rename-wrap" style="padding-left:calc(28px + ${depth} * 12px)">
                            <input type="text" class="nav-inline-rename-input" id="sidebar-inline-rename-input" data-rename-id="${esc(doc.id)}" data-rename-kind="doc" value="${esc(draftVal)}" aria-label="${esc(`Rename ${docTitle}`)}" maxlength="255">
                        </div>
                    </div>
                `);
            } else {
                pagesParts.push(`
                    <div class="nav-tree-row${isActive ? " active" : ""}" data-page-row-id="${esc(doc.id)}" data-depth="${depth}">
                        ${hasSubPages ? `
                            <button type="button" class="nav-tree-toggle" style="left:${toggleLeftStyle}" data-toggle-doc-children="${esc(doc.id)}" aria-expanded="${String(!isDocCollapsed)}" aria-label="${esc(toggleActionLabel)}" title="${esc(toggleActionLabel)}">
                                ${isDocCollapsed ? svgIcons.chevronRight : svgIcons.chevronDown}
                            </button>
                        ` : ""}
                        <button type="button" class="nav-item${isActive ? " active" : ""}${presenceHtml ? " has-trailing" : ""}" style="padding-left:${paddingLeftStyle}" data-select-kind="doc" data-select-id="${esc(doc.id)}" data-select-type="${esc(pageType)}" data-select-title="${esc(docTitle)}" title="${esc(docTitle)}"${isActive ? ' aria-current="page"' : ""}>
                            <span class="nav-item-label${hasSubPages ? "" : " leaf-page-label"}">
                                <span class="nav-item-title">${esc(docTitle)}</span>
                            </span>
                            <span class="nav-item-trailing">${presenceHtml}</span>
                        </button>
                        <button type="button" class="nav-row-more-btn" data-row-menu-kind="doc" data-row-menu-id="${esc(doc.id)}" data-row-menu-type="${esc(pageType)}" data-row-menu-title="${esc(docTitle)}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(moreActionsLabel)}" title="${esc(moreActionsLabel)}">
                            ${svgIcons.kebabHorizontal}
                        </button>
                        <button type="button" class="nav-row-add-btn" data-create-doc-parent="${esc(doc.id)}" aria-label="${esc(addSubpageLabel)}" title="${esc(addSubpageLabel)}">
                            ${svgIcons.plus}
                        </button>
                    </div>
                `);
            }
            if (hasSubPages && !isDocCollapsed) {
                renderDocTree(doc.id, depth + 1);
            }
        }
    }

    const rootDocs = byParent.get("__root__") || [];
    if (rootDocs.length > 0) {
        renderDocTree("__root__", 0);
    }

    for (const section of sections) {
        const safeColor = safeClassToken(section.color);
        const colorClass = safeColor ? ` bookmark-${safeColor}` : "";
        const isCollapsed = collapsedSectionIds.has(section.id);
        const isSectionSelected = selected.kind === "section" && selected.id === section.id;
        const isSectionActive = isSectionSelected && (selected.source ? selected.source === "pages" : true);
        const sectionTitle = section.title || "Untitled section";
        const sectionPresenceHtml = renderPresencePills(participationsByDoc.get(section.id) || []);
        const rawTargetDate = section.target_date ?? section.targetDate ?? null;
        const statusLabel = section.status ? formatSectionStatusLabel(section.status) : "";
        const dateLabel = rawTargetDate ? formatSectionTargetDate(rawTargetDate) : "";
        const subtitleParts = [
            statusLabel ? `<span>${esc(statusLabel)}</span>` : "",
            statusLabel && dateLabel ? '<span aria-hidden="true"> &middot; </span>' : "",
            dateLabel ? `<time datetime="${esc(String(rawTargetDate))}">${esc(dateLabel)}</time>` : "",
        ].join("");
        const subtitleHtml = subtitleParts ? `<span class="nav-section-subtitle">${subtitleParts}</span>` : "";
        const toggleLabel = `${isCollapsed ? "Expand" : "Collapse"} ${sectionTitle}`;
        const addInSectionLabel = `New page in ${sectionTitle}`;
        const moreSectionLabel = `More actions for ${sectionTitle}`;
        const isRenamingSection = Boolean(
            renamingRow &&
            renamingRow.kind === "section" &&
            renamingRow.id === section.id,
        );

        if (isRenamingSection) {
            const draftVal = renamingRow.draftTitle ?? sectionTitle;
            pagesParts.push(`
                <div class="nav-section-row is-renaming${isSectionActive ? " active" : ""}${isCollapsed ? " is-collapsed" : ""}" data-section-row-id="${esc(section.id)}">
                    <div class="nav-inline-rename-wrap" style="padding-left:28px">
                        <input type="text" class="nav-inline-rename-input" id="sidebar-inline-rename-input" data-rename-id="${esc(section.id)}" data-rename-kind="section" value="${esc(draftVal)}" aria-label="${esc(`Rename ${sectionTitle}`)}" maxlength="255">
                    </div>
                </div>
            `);
        } else {
            pagesParts.push(`
                <div class="nav-section-row${isSectionActive ? " active" : ""}${isCollapsed ? " is-collapsed" : ""}" data-section-row-id="${esc(section.id)}">
                    <button type="button" class="nav-section-toggle" data-toggle-section-id="${esc(section.id)}" aria-expanded="${String(!isCollapsed)}" aria-label="${esc(toggleLabel)}" title="${esc(toggleLabel)}">
                        ${isCollapsed ? svgIcons.chevronRight : svgIcons.chevronDown}
                    </button>
                    <button type="button" class="nav-section-header${isSectionActive ? " active" : ""}${isCollapsed ? " is-collapsed" : ""}${sectionPresenceHtml ? " has-trailing" : ""}" data-select-kind="section" data-select-id="${esc(section.id)}" data-select-title="${esc(sectionTitle)}" title="${esc(sectionTitle)}"${isSectionActive ? ' aria-current="page"' : ""}>
                        <span class="nav-section-left">
                            <span class="bookmark-dot${colorClass}" aria-hidden="true">${svgIcons.bookmark}</span>
                            <span class="nav-section-label">
                                <span class="nav-section-title">${esc(sectionTitle)}</span>
                                ${subtitleHtml}
                            </span>
                        </span>
                        <span class="nav-item-trailing">${sectionPresenceHtml}</span>
                    </button>
                    <button type="button" class="nav-row-more-btn" data-row-menu-kind="section" data-row-menu-id="${esc(section.id)}" data-row-menu-title="${esc(sectionTitle)}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(moreSectionLabel)}" title="${esc(moreSectionLabel)}">
                        ${svgIcons.kebabHorizontal}
                    </button>
                    <button type="button" class="nav-row-add-btn" data-create-doc-parent="${esc(section.id)}" aria-label="${esc(addInSectionLabel)}" title="${esc(addInSectionLabel)}">
                        ${svgIcons.plus}
                    </button>
                </div>
            `);
        }
        if (!isCollapsed) {
            renderDocTree(section.id, 1);
        }
    }

    if (rootDocs.length === 0 && sections.length === 0) {
        pagesParts.push('<div class="empty-state">No additional pages in this Noodle.</div>');
    }

    navParts.push(`
        <div class="nav-group nav-pages-group" id="sidebar-pages-group" role="group" aria-label="Pages">
            <div class="nav-group-header" id="sidebar-pages-header">
                <span class="nav-group-label">Pages</span>
                <button type="button" class="icon-btn nav-group-add-btn" id="create-root-page-btn" data-create-doc-root="true" aria-label="New page" title="New page">
                    ${svgIcons.plus}
                </button>
            </div>
            ${pagesParts.join("")}
        </div>
    `);

    return navParts.join("");
}

export function renderUpdatesListHtml(overview) {
    const updatesUnavailable = overview?.statusUpdates === null && !Array.isArray(overview?.status_updates);
    const statusUpdates = Array.isArray(overview?.statusUpdates)
        ? overview.statusUpdates
        : Array.isArray(overview?.status_updates)
            ? overview.status_updates
            : [];
    const cardsHtml = updatesUnavailable
        ? '<div class="error-banner" role="alert"><strong>Could not load status updates:</strong> Status updates are temporarily unavailable.</div>'
        : statusUpdates.length === 0
            ? renderBlankSlateHtml({
                iconHtml: svgIcons.pulse24,
                title: "No updates yet",
                description: "Updates will appear here when they’re posted.",
            })
            : `<div class="feed-list">${statusUpdates.map((upd) => {
                const dateLabel = upd.created_at || upd.updated_at || upd.target_date || "";
                const authorLogin = upd.author?.login || upd.user?.login || "";
                return `
                    <button type="button" class="feed-card" data-select-kind="status_update" data-select-id="${esc(upd.id || "")}" data-select-title="${esc(upd.title || "Status Update")}">
                        <div class="feed-card-header">
                            <h3 class="feed-card-title">${esc(upd.title || "Status Update")}</h3>
                            ${renderBadgeStatus(upd.status)}
                        </div>
                        <div class="doc-meta">
                            ${authorLogin ? `<span>By @${esc(authorLogin)}</span>` : ""}
                            ${dateLabel ? `<span>${esc(dateLabel)}</span>` : ""}
                        </div>
                    </button>
                `;
            }).join("")}</div>`;
    return `
        <article>
            <header class="doc-header">
                <h1 class="doc-title">Updates</h1>
            </header>
            ${cardsHtml}
        </article>
    `;
}

export function renderSectionViewHtml({ section, overview, editable = false }) {
    const docs = Array.isArray(overview?.docs) ? overview.docs : [];
    const sectionId = section?.id || "";
    const displayTitle = section?.title || "Section";
    const status = section?.status || null;
    const targetDate = section?.target_date || section?.targetDate || null;
    const markdown = typeof section?.markdown === "string" ? section.markdown : "";
    const hasMarkdown = Boolean(markdown.trim());
    const hasBaseSequence = section?.base_sequence !== undefined && section?.base_sequence !== null
        ? true
        : (section?.baseSequence !== undefined && section?.baseSequence !== null);

    const directChildren = docs
        .filter((d) => d && d.type !== "section" && (d.parent_id === sectionId || (!d.parent_id && d.section_id === sectionId)))
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));

    const metaParts = [];
    if (status) metaParts.push(renderBadgeStatus(status));
    if (targetDate) metaParts.push(`<span class="section-target-date">Target: ${esc(targetDate)}</span>`);

    const childRowsHtml = directChildren.map((child) => {
        const childType = child.type || "document";
        const childTitle = child.title || "Untitled";
        const childIcon = childType === "html" || ["corkboard", "doodle"].includes(childType)
            ? svgIcons.board
            : svgIcons.doc;
        return `
            <li>
                <button type="button" class="section-page-link" data-select-kind="doc" data-select-id="${esc(child.id)}" data-select-type="${esc(childType)}" data-select-title="${esc(childTitle)}">
                    <span class="section-page-link-icon" aria-hidden="true">${childIcon}</span>
                    <span>${esc(childTitle)}</span>
                </button>
            </li>
        `;
    }).join("");

    let pagesSectionHtml = "";
    if (directChildren.length > 0) {
        pagesSectionHtml = `
            <section class="section-pages-block" aria-label="Section pages">
                <div class="section-pages-header">
                    <h2 class="section-pages-heading">Pages</h2>
                    <button type="button" class="btn" data-create-doc-parent="${esc(sectionId)}" aria-label="${esc(`New page in ${displayTitle}`)}">New page</button>
                </div>
                <ul class="section-pages-list" role="list">
                    ${childRowsHtml}
                </ul>
            </section>
        `;
    } else {
        pagesSectionHtml = `
            <section aria-label="Section pages">
                ${renderBlankSlateHtml({
                    headingLevel: 2,
                    iconHtml: svgIcons.plus24,
                    title: "Build your section",
                    description: "Sections help you organize your work by grouping related pages.",
                    outlined: true,
                    extraClass: "section-empty-pages",
                    actionHtml: `<button type="button" class="btn btn-primary" data-create-doc-parent="${esc(sectionId)}" aria-label="${esc(`Create page in ${displayTitle}`)}">Create page</button>`,
                })}
            </section>
        `;
    }

    const titleAttrs = editable
        ? ' class="doc-title doc-editable-target" tabindex="0" aria-describedby="doc-edit-hint"'
        : ' class="doc-title"';
    const bodyAttrs = editable
        ? ' class="markdown-body doc-editable-target" tabindex="0" aria-describedby="doc-edit-hint"'
        : ' class="markdown-body"';
    const bodyHtml = hasMarkdown
        ? `<div${bodyAttrs}>${renderMarkdownToHtml(markdown, { interactiveTasks: editable && hasBaseSequence })}</div>`
        : editable
            ? '<div class="markdown-body doc-editable-target section-empty-overview" tabindex="0" aria-label="Section overview" aria-describedby="doc-edit-hint"><span class="section-empty-placeholder" aria-hidden="true">Add a description</span></div>'
            : "";

    return `
        <article class="section-article" data-section-id="${esc(sectionId)}">
            <header class="doc-header">
                <h1${titleAttrs}>${esc(displayTitle)}</h1>
                ${metaParts.length > 0 ? `<div class="doc-meta section-meta">${metaParts.join("")}</div>` : ""}
            </header>
            <div id="doc-inline-banner"></div>
            ${bodyHtml}
            ${pagesSectionHtml}
        </article>
    `;
}

export function syncSidebarCollapsedDom({ sidebar, sidebarCollapseBtn, sidebarExpandBtn }, collapsed) {
    if (!sidebar) return false;
    const wasCollapsed = sidebar.classList.contains("collapsed");
    sidebar.classList.toggle("collapsed", collapsed);
    sidebar.inert = collapsed;
    sidebar.setAttribute("aria-hidden", String(collapsed));
    if (sidebarCollapseBtn) {
        sidebarCollapseBtn.setAttribute("aria-expanded", String(!collapsed));
    }
    if (sidebarExpandBtn) {
        sidebarExpandBtn.hidden = !collapsed;
        sidebarExpandBtn.setAttribute("aria-expanded", String(!collapsed));
    }
    return wasCollapsed && !collapsed;
}

function renderPageHeaderIcon(kind, pageType) {
    if (kind === "overview") return svgIcons.home;
    if (kind === "section") return svgIcons.bookmark;
    if (kind === "decision" || kind === "decisions") return svgIcons.scale;
    if (kind === "updates" || kind === "status_update") return svgIcons.pulse;
    if (pageType === "html" || ["corkboard", "doodle"].includes(pageType)) return svgIcons.board;
    return svgIcons.doc;
}

export function injectPreviewCsp(rawHtml) {
    const raw = String(rawHtml ?? "");
    const clean = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
    // Emit a controlled <!DOCTYPE html> and CSP <meta> before any untrusted bytes so
    // standards mode (CSS1Compat) is always active and comment/doctype parser differentials
    // (such as <!--><script>...) can never execute markup ahead of the policy.
    return `<!DOCTYPE html>${previewCspMeta}${clean}`;
}

export function buildSandboxedHtmlSrcdoc(rawHtml) {
    return injectPreviewCsp(rawHtml);
}

export function renderHtmlPageView({
    html = "",
    previewUrl = "",
    title = "HTML Page",
    viewMode = "preview",
    frameRev = 0,
} = {}) {
    if (viewMode === "code") {
        return [
            '<div id="doc-inline-banner" class="full-bleed-banner-slot"></div>',
            `<div class="html-code-view" tabindex="0" role="region" aria-label="HTML source code"><pre class="html-code-pre"><code class="html-code-content">${esc(html ?? "")}</code></pre></div>`,
        ].join("");
    }
    const revNum = Number(frameRev) || 0;
    let previewSrc = "about:blank";
    if (typeof previewUrl === "string" && previewUrl.startsWith("/api/html-preview?")) {
        const sep = previewUrl.includes("?") ? "&" : "?";
        previewSrc = `${previewUrl}${sep}_f=${revNum}`;
    }
    return [
        '<div id="doc-inline-banner" class="full-bleed-banner-slot"></div>',
        `<iframe class="html-preview-frame" title="${esc(`HTML preview: ${title || "HTML Page"}`)}" sandbox="allow-scripts" referrerpolicy="no-referrer" src="${esc(previewSrc)}" data-frame-rev="${revNum}"></iframe>`,
    ].join("");
}

export const DOODLE_MIN_ZOOM = 0.25;
export const DOODLE_MAX_ZOOM = 4;
export const DOODLE_ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

export function clampDoodleZoom(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 1;
    return Math.min(DOODLE_MAX_ZOOM, Math.max(DOODLE_MIN_ZOOM, num));
}

export function stepDoodleZoom(currentZoom, direction) {
    const current = clampDoodleZoom(currentZoom);
    if (direction > 0) {
        for (const step of DOODLE_ZOOM_STEPS) {
            if (step > current + 0.01) return step;
        }
        return DOODLE_MAX_ZOOM;
    }
    if (direction < 0) {
        for (let i = DOODLE_ZOOM_STEPS.length - 1; i >= 0; i--) {
            if (DOODLE_ZOOM_STEPS[i] < current - 0.01) return DOODLE_ZOOM_STEPS[i];
        }
        return DOODLE_MIN_ZOOM;
    }
    return current;
}

export function zoomDoodleViewportAt(viewportState, nextZoom, focalPoint = { x: 0, y: 0 }) {
    const currentZoom = clampDoodleZoom(viewportState?.zoom ?? 1);
    const targetZoom = clampDoodleZoom(nextZoom);
    const fx = Number.isFinite(focalPoint?.x) ? focalPoint.x : 0;
    const fy = Number.isFinite(focalPoint?.y) ? focalPoint.y : 0;
    const panX = Number.isFinite(viewportState?.panX) ? viewportState.panX : 0;
    const panY = Number.isFinite(viewportState?.panY) ? viewportState.panY : 0;
    const worldX = (fx - panX) / currentZoom;
    const worldY = (fy - panY) / currentZoom;
    return {
        zoom: targetZoom,
        panX: fx - worldX * targetZoom,
        panY: fy - worldY * targetZoom,
    };
}

export function computeDoodleBounds(board) {
    const shapes = Array.isArray(board?.shapes) ? board.shapes : [];
    const connectors = Array.isArray(board?.connectors) ? board.connectors : [];
    if (shapes.length === 0 && connectors.length === 0) {
        return { minX: 0, minY: 0, maxX: 800, maxY: 480, width: 800, height: 480, isEmpty: true };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const s of shapes) {
        if (!s || typeof s !== "object") continue;
        const hasPoints = Array.isArray(s.points) && s.points.length > 0;
        if (hasPoints) {
            for (const pt of s.points) {
                const px = Number(Array.isArray(pt) ? pt[0] : pt?.x);
                const py = Number(Array.isArray(pt) ? pt[1] : pt?.y);
                if (Number.isFinite(px) && Number.isFinite(py)) {
                    minX = Math.min(minX, px);
                    minY = Math.min(minY, py);
                    maxX = Math.max(maxX, px);
                    maxY = Math.max(maxY, py);
                }
            }
        }
        if (s.kind === "drawing" || (hasPoints && s.box === undefined && s.x === undefined && s.y === undefined)) {
            continue;
        }
        const sx = Number(s.box?.x ?? s.x ?? 0);
        const sy = Number(s.box?.y ?? s.y ?? 0);
        const sw = Math.max(20, Number(s.box?.width ?? s.width ?? 140));
        const sh = Math.max(20, Number(s.box?.height ?? s.height ?? 60));
        if (Number.isFinite(sx) && Number.isFinite(sy)) {
            minX = Math.min(minX, sx);
            minY = Math.min(minY, sy);
            maxX = Math.max(maxX, sx + sw);
            maxY = Math.max(maxY, sy + (s.kind === "actor" ? sh + 22 : sh));
        }
    }

    for (const c of connectors) {
        if (!c || !Array.isArray(c.waypoints)) continue;
        for (const wp of c.waypoints) {
            const wx = Number(wp?.x);
            const wy = Number(wp?.y);
            if (Number.isFinite(wx) && Number.isFinite(wy)) {
                minX = Math.min(minX, wx);
                minY = Math.min(minY, wy);
                maxX = Math.max(maxX, wx);
                maxY = Math.max(maxY, wy);
            }
        }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
        minX = 0;
        minY = 0;
        maxX = 800;
        maxY = 480;
    }

    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const width = Math.max(120, maxX - minX);
    const height = Math.max(80, maxY - minY);
    return {
        minX: centerX - width / 2,
        minY: centerY - height / 2,
        maxX: centerX + width / 2,
        maxY: centerY + height / 2,
        width,
        height,
        isEmpty: false,
    };
}

export function fitDoodleViewport(bounds, viewportWidth, viewportHeight, padding = 48) {
    const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 800;
    const vh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 520;
    const bw = Math.max(1, Number(bounds?.width) || 400);
    const bh = Math.max(1, Number(bounds?.height) || 260);
    const minX = Number.isFinite(bounds?.minX) ? bounds.minX : 0;
    const minY = Number.isFinite(bounds?.minY) ? bounds.minY : 0;
    const availW = Math.max(40, vw - padding * 2);
    const availH = Math.max(40, vh - padding * 2);
    const fitScale = Math.min(availW / bw, availH / bh);
    const zoom = clampDoodleZoom(Math.min(1, fitScale));
    const centerX = minX + bw / 2;
    const centerY = minY + bh / 2;
    return {
        zoom,
        panX: vw / 2 - centerX * zoom,
        panY: vh / 2 - centerY * zoom,
    };
}

function safeSvgPaint(rawColor, fallback) {
    if (typeof rawColor !== "string") return fallback;
    const trimmed = rawColor.trim();
    // Accept only opaque 3-digit or 6-digit hex colors so WCAG foreground contrast is exact regardless of theme background.
    if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed)) return trimmed;
    return fallback;
}

function srgbChannelToLinear(channel255) {
    const s = Math.max(0, Math.min(255, channel255)) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminanceRgb(r, g, b) {
    return 0.2126 * srgbChannelToLinear(r) + 0.7152 * srgbChannelToLinear(g) + 0.0722 * srgbChannelToLinear(b);
}

const darkTextLuminance = relativeLuminanceRgb(0x1f, 0x23, 0x28);
const lightTextLuminance = relativeLuminanceRgb(0xf0, 0xf6, 0xfc);

function wcagContrastRatio(l1, l2) {
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
}

export function pickShapeLabelFill(customFill, shapeKind) {
    // Actor labels render beneath the figure on the canvas background rather than inside the shape fill.
    if (shapeKind === "actor" || typeof customFill !== "string" || !/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(customFill)) {
        return "var(--fg-default)";
    }
    const hex = customFill.slice(1);
    let r = 0;
    let g = 0;
    let b = 0;
    if (hex.length === 3) {
        r = Number.parseInt(hex[0] + hex[0], 16);
        g = Number.parseInt(hex[1] + hex[1], 16);
        b = Number.parseInt(hex[2] + hex[2], 16);
    } else {
        r = Number.parseInt(hex.slice(0, 2), 16);
        g = Number.parseInt(hex.slice(2, 4), 16);
        b = Number.parseInt(hex.slice(4, 6), 16);
    }
    const bgLum = relativeLuminanceRgb(r, g, b);
    const darkContrast = wcagContrastRatio(bgLum, darkTextLuminance);
    const lightContrast = wcagContrastRatio(bgLum, lightTextLuminance);
    return darkContrast >= lightContrast ? "#1f2328" : "#f0f6fc";
}

export function intersectDoodleShapeOutline(shape, towardPoint) {
    const sx = Number(shape?.box?.x ?? shape?.x ?? 0);
    const sy = Number(shape?.box?.y ?? shape?.y ?? 0);
    const sw = Math.max(1, Number(shape?.box?.width ?? shape?.width ?? 140));
    const sh = Math.max(1, Number(shape?.box?.height ?? shape?.height ?? 60));
    const hw = sw / 2;
    const hh = sh / 2;
    const cx = sx + hw;
    const cy = sy + hh;
    const dx = Number(towardPoint?.x ?? cx) - cx;
    const dy = Number(towardPoint?.y ?? cy) - cy;
    if (Math.hypot(dx, dy) < 1e-6 || shape?.kind === "text" || shape?.kind === "drawing") {
        return { x: cx, y: cy };
    }
    let scale = 1;
    if (shape?.kind === "ellipse") {
        const denom = Math.hypot(dx / hw, dy / hh);
        scale = denom > 0 ? 1 / denom : 0;
    } else if (shape?.kind === "diamond") {
        const denom = Math.abs(dx) / hw + Math.abs(dy) / hh;
        scale = denom > 0 ? 1 / denom : 0;
    } else {
        const denom = Math.max(Math.abs(dx) / hw, Math.abs(dy) / hh);
        scale = denom > 0 ? 1 / denom : 0;
    }
    return {
        x: Math.round((cx + dx * scale) * 100) / 100,
        y: Math.round((cy + dy * scale) * 100) / 100,
    };
}

const narrowDoodleChars = new Set([..."iljtfrI1!.,:;'|()[]"]);
const wideDoodleChars = new Set([..."mwMW@%&"]);

export function estimateDoodleTextWidth(text, fontSize = 12, fontWeight = 500) {
    const str = String(text ?? "");
    if (!str) return 0;
    const weightScale = fontWeight >= 600 ? 1.04 : 1;
    let total = 0;
    for (const ch of str) {
        const cp = ch.codePointAt(0) ?? 0;
        if (ch === " ") {
            total += 0.3 * fontSize;
        } else if (narrowDoodleChars.has(ch)) {
            total += 0.34 * fontSize;
        } else if (wideDoodleChars.has(ch)) {
            total += 0.84 * fontSize;
        } else if (cp >= 0x1100) {
            total += 1.0 * fontSize;
        } else if (cp >= 0x41 && cp <= 0x5a) {
            total += 0.68 * fontSize;
        } else {
            total += 0.56 * fontSize;
        }
    }
    return total * weightScale;
}

function splitLongDoodleToken(token, maxWidthPx, fontSize, fontWeight) {
    const chunks = [];
    let current = "";
    for (const ch of token) {
        const next = current + ch;
        if (current && estimateDoodleTextWidth(next, fontSize, fontWeight) > maxWidthPx) {
            chunks.push(current);
            current = ch;
        } else {
            current = next;
        }
    }
    if (current) chunks.push(current);
    return chunks;
}

function ellipsizeDoodleLine(line, maxWidthPx, fontSize, fontWeight) {
    const clean = String(line ?? "").trimEnd();
    if (!clean) return "…";
    const chars = [...clean];
    while (chars.length > 1 && estimateDoodleTextWidth(`${chars.join("").trimEnd()}…`, fontSize, fontWeight) > maxWidthPx) {
        chars.pop();
    }
    return `${chars.join("").trimEnd()}…`;
}

export function wrapDoodleLabelLines(label, {
    maxWidthPx = 116,
    maxHeightPx = 44,
    fontSize = 12,
    fontWeight = 500,
    lineHeight = Math.round(fontSize * 1.3),
} = {}) {
    const raw = String(label ?? "").replace(/\r\n/g, "\n");
    if (!raw.trim()) return [];
    const safeWidth = Math.max(18, Number(maxWidthPx) || 116);
    const safeLineHeight = Math.max(12, Number(lineHeight) || Math.round(fontSize * 1.3));
    const maxLines = Math.max(1, Math.floor(Math.max(safeLineHeight, Number(maxHeightPx) || 44) / safeLineHeight));

    const wrapped = [];
    const paragraphs = raw.split("\n");
    for (const para of paragraphs) {
        const trimmed = para.trim();
        if (!trimmed) {
            if (wrapped.length > 0 && wrapped.at(-1) !== "") {
                wrapped.push("");
            }
            continue;
        }
        const words = trimmed.split(/\s+/);
        let currentLine = "";
        for (const word of words) {
            if (estimateDoodleTextWidth(word, fontSize, fontWeight) > safeWidth) {
                if (currentLine) {
                    wrapped.push(currentLine);
                    currentLine = "";
                }
                const pieces = splitLongDoodleToken(word, safeWidth, fontSize, fontWeight);
                for (let i = 0; i < pieces.length - 1; i++) {
                    wrapped.push(pieces[i]);
                }
                currentLine = pieces.at(-1) || "";
                continue;
            }
            if (!currentLine) {
                currentLine = word;
                continue;
            }
            const candidate = `${currentLine} ${word}`;
            if (estimateDoodleTextWidth(candidate, fontSize, fontWeight) <= safeWidth) {
                currentLine = candidate;
            } else {
                wrapped.push(currentLine);
                currentLine = word;
            }
        }
        if (currentLine) {
            wrapped.push(currentLine);
        }
    }

    while (wrapped.length > 0 && wrapped.at(-1) === "") {
        wrapped.pop();
    }
    if (wrapped.length === 0) return [];

    if (wrapped.length > maxLines) {
        const clamped = wrapped.slice(0, maxLines);
        clamped[maxLines - 1] = ellipsizeDoodleLine(clamped[maxLines - 1], safeWidth, fontSize, fontWeight);
        return clamped;
    }
    if (wrapped.length === 1 && estimateDoodleTextWidth(wrapped[0], fontSize, fontWeight) > safeWidth) {
        return [ellipsizeDoodleLine(wrapped[0], safeWidth, fontSize, fontWeight)];
    }
    return wrapped;
}

function renderSvgWrappedText({
    label,
    x,
    centerY = 0,
    topBaselineY = null,
    maxWidthPx,
    maxHeightPx,
    fill,
    fontSize = 12,
    fontWeight = 500,
}) {
    const lineHeight = Math.round(fontSize * 1.3);
    const lines = wrapDoodleLabelLines(label, {
        maxWidthPx,
        maxHeightPx,
        fontSize,
        fontWeight,
        lineHeight,
    });
    if (lines.length === 0) return "";
    const firstY = topBaselineY !== null
        ? Math.round(topBaselineY * 100) / 100
        : Math.round((centerY + 4 - ((lines.length - 1) * lineHeight) / 2) * 100) / 100;
    if (lines.length === 1) {
        return `<text x="${x}" y="${firstY}" text-anchor="middle" fill="${fill}" font-size="${fontSize}" font-weight="${fontWeight}">${esc(lines[0])}</text>`;
    }
    const tspans = lines
        .map((line, idx) => `<tspan x="${x}" dy="${idx === 0 ? 0 : lineHeight}">${esc(line)}</tspan>`)
        .join("");
    return `<text x="${x}" y="${firstY}" text-anchor="middle" fill="${fill}" font-size="${fontSize}" font-weight="${fontWeight}">${tspans}</text>`;
}

export function renderDoodleHtml(board) {
    const shapes = Array.isArray(board?.shapes) ? board.shapes : [];
    const connectors = Array.isArray(board?.connectors) ? board.connectors : [];
    const bounds = computeDoodleBounds(board);
    if (bounds.isEmpty) {
        return '<div class="doodle-viewport is-empty" id="doodle-viewport"><div class="empty-state">This Doodle is empty.</div></div>';
    }

    const shapeMap = new Map();
    for (const s of shapes) {
        if (s && s.id) shapeMap.set(s.id, s);
    }

    const svgParts = [
        '<div class="doodle-viewport" id="doodle-viewport" tabindex="0" role="region" aria-label="Doodle canvas" data-zoom="1" data-pan-x="0" data-pan-y="0">',
        '<svg class="doodle-svg" id="doodle-svg" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">',
        "<defs>",
        '<pattern id="doodle-dot-grid" width="24" height="24" patternUnits="userSpaceOnUse">',
        '<circle cx="1" cy="1" r="1" fill="var(--border-default)" opacity="0.7" />',
        "</pattern>",
        '<marker id="doodle-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">',
        '<path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="var(--fg-muted)" />',
        "</marker>",
        "</defs>",
        '<rect class="doodle-grid-bg" width="100%" height="100%" fill="url(#doodle-dot-grid)" />',
        '<g class="doodle-camera" id="doodle-camera" transform="translate(0, 0) scale(1)">',
    ];

    const filledSections = shapes
        .filter((s) => s?.kind === "section" && safeSvgPaint(s.fill ?? s.color, ""))
        .map((s) => ({
            id: s.id || null,
            x: Number(s.box?.x ?? s.x ?? 0),
            y: Number(s.box?.y ?? s.y ?? 0),
            w: Number(s.box?.width ?? s.width ?? 140),
            h: Number(s.box?.height ?? s.height ?? 60),
            fill: safeSvgPaint(s.fill ?? s.color, ""),
        }));

    function findEnclosingSectionFill(px, py, excludeId = null) {
        let match = "";
        for (const sec of filledSections) {
            if (excludeId && sec.id === excludeId) continue;
            if (px >= sec.x && px <= sec.x + sec.w && py >= sec.y && py <= sec.y + sec.h) {
                match = sec.fill;
            }
        }
        return match;
    }

    function emitShape(s) {
        if (!s || typeof s !== "object") return;
        const sx = Number(s.box?.x ?? s.x ?? 0);
        const sy = Number(s.box?.y ?? s.y ?? 0);
        const sw = Number(s.box?.width ?? s.width ?? 140);
        const sh = Number(s.box?.height ?? s.height ?? 60);
        const kind = s.kind || "rounded";
        const isSection = kind === "section";
        const defaultFill = isSection
            ? "transparent"
            : kind === "sticky"
                ? "var(--bg-attention-subtle)"
                : "var(--bg-default)";
        const customHexFill = safeSvgPaint(s.fill ?? s.color, "");
        const fill = customHexFill || defaultFill;
        const stroke = safeSvgPaint(s.stroke ?? s.borderColor, "var(--border-default)");
        const dash = isSection || s.line?.dashed ? ' stroke-dasharray="5,4"' : "";
        const label = s.label !== undefined ? String(s.label) : (isSection ? "Section" : "");

        if (kind === "drawing") {
            const validPts = Array.isArray(s.points)
                ? s.points
                    .map((pt) => ({
                        x: Number(Array.isArray(pt) ? pt[0] : pt?.x),
                        y: Number(Array.isArray(pt) ? pt[1] : pt?.y),
                    }))
                    .filter((pt) => Number.isFinite(pt.x) && Number.isFinite(pt.y))
                : [];
            if (validPts.length === 1) {
                svgParts.push(`<circle class="doodle-shape" data-shape-id="${esc(s.id || "")}" cx="${validPts[0].x}" cy="${validPts[0].y}" r="2" fill="${stroke}"/>`);
            } else if (validPts.length > 1) {
                const dPts = validPts.map((pt) => `${pt.x},${pt.y}`).join(" ");
                svgParts.push(`<polyline class="doodle-shape" data-shape-id="${esc(s.id || "")}" points="${dPts}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${dash}/>`);
            }
            return;
        }

        if (kind === "text") {
            const tx = sx + sw / 2;
            const ty = sy + sh / 2;
            // Text shapes never paint a background box; compute contrast solely against the actual backdrop.
            const textFill = pickShapeLabelFill(findEnclosingSectionFill(tx, ty), "text");
            const textSvg = renderSvgWrappedText({
                label,
                x: tx,
                centerY: ty,
                maxWidthPx: Math.max(32, sw - 8),
                maxHeightPx: Math.max(18, sh - 4),
                fill: textFill,
                fontSize: 13,
                fontWeight: 500,
            });
            svgParts.push(
                `<g class="doodle-shape" data-shape-id="${esc(s.id || "")}">`,
                textSvg,
                "</g>",
            );
            return;
        }

        let shapeGraphic = "";
        let centerY = sy + sh / 2;
        let topBaselineY = null;
        let maxWidthPx = Math.max(24, sw - 24);
        let maxHeightPx = Math.max(16, sh - 16);

        if (kind === "ellipse") {
            shapeGraphic = `<ellipse cx="${sx + sw / 2}" cy="${sy + sh / 2}" rx="${sw / 2}" ry="${sh / 2}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"${dash}/>`;
            maxWidthPx = Math.max(24, sw * 0.72 - 10);
            maxHeightPx = Math.max(16, sh * 0.76 - 6);
        } else if (kind === "diamond") {
            const pts = `${sx + sw / 2},${sy} ${sx + sw},${sy + sh / 2} ${sx + sw / 2},${sy + sh} ${sx},${sy + sh / 2}`;
            shapeGraphic = `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"${dash}/>`;
            maxWidthPx = Math.max(24, sw * 0.58 - 8);
            maxHeightPx = Math.max(16, sh * 0.64);
        } else if (kind === "database") {
            const ry = Math.min(12, Math.max(6, sh * 0.16));
            const pathD = `M ${sx} ${sy + ry} L ${sx} ${sy + sh - ry} A ${sw / 2} ${ry} 0 0 0 ${sx + sw} ${sy + sh - ry} L ${sx + sw} ${sy + ry}`;
            shapeGraphic = [
                `<path d="${pathD}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"${dash}/>`,
                `<ellipse cx="${sx + sw / 2}" cy="${sy + ry}" rx="${sw / 2}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"${dash}/>`,
            ].join("");
            centerY = sy + ry + (sh - ry) / 2;
            maxHeightPx = Math.max(16, sh - ry * 2 - 10);
        } else if (kind === "actor") {
            const cx = sx + sw / 2;
            const headR = Math.min(12, Math.max(7, Math.min(sw, sh) * 0.18));
            const headCy = sy + headR + 4;
            const torsoTop = headCy + headR;
            const torsoBot = sy + sh * 0.68;
            const armY = torsoTop + (torsoBot - torsoTop) * 0.35;
            const armSpan = Math.min(sw * 0.35, 22);
            const legBot = sy + sh - 2;
            shapeGraphic = [
                `<circle cx="${cx}" cy="${headCy}" r="${headR}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`,
                `<path d="M ${cx} ${torsoTop} L ${cx} ${torsoBot} M ${cx - armSpan} ${armY} L ${cx + armSpan} ${armY} M ${cx} ${torsoBot} L ${cx - armSpan * 0.8} ${legBot} M ${cx} ${torsoBot} L ${cx + armSpan * 0.8} ${legBot}" fill="none" stroke="${stroke}" stroke-width="1.5" stroke-linecap="round"/>`,
            ].join("");
            topBaselineY = sy + sh + 15;
            maxWidthPx = Math.max(48, sw + 28);
            maxHeightPx = 34;
        } else {
            const rx = kind === "rectangle" ? 2 : kind === "sticky" ? 4 : 8;
            const stickyUnderlay = kind === "sticky" && !customHexFill
                ? `<rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="${rx}" fill="var(--bg-default)"/>`
                : "";
            shapeGraphic = `${stickyUnderlay}<rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"${dash}/>`;
            if (isSection) {
                topBaselineY = sy + 20;
                maxWidthPx = Math.max(24, sw - 24);
                maxHeightPx = Math.max(16, Math.min(sh - 12, 36));
            } else if (kind === "sticky") {
                maxWidthPx = Math.max(24, sw - 28);
                maxHeightPx = Math.max(16, sh - 24);
            }
        }

        const labelX = sx + sw / 2;
        const sampleY = topBaselineY !== null ? topBaselineY : centerY;
        const labelFill = kind === "actor"
            ? pickShapeLabelFill(findEnclosingSectionFill(labelX, sampleY), "text")
            : isSection
                ? pickShapeLabelFill(customHexFill || findEnclosingSectionFill(labelX, sampleY, s.id || null), "section")
                // Opaque shapes without customHexFill paint var(--bg-default)/var(--bg-attention-subtle), never the enclosing section fill.
                : pickShapeLabelFill(customHexFill, kind);

        const textSvg = label ? renderSvgWrappedText({
            label,
            x: labelX,
            centerY,
            topBaselineY,
            maxWidthPx,
            maxHeightPx,
            fill: labelFill,
            fontSize: 12,
            fontWeight: isSection ? 600 : 500,
        }) : "";

        svgParts.push(
            `<g class="doodle-shape" data-shape-id="${esc(s.id || "")}">`,
            shapeGraphic,
            textSvg,
            "</g>",
        );
    }

    // 1. Paint section containers first so filled sections never occlude connectors or child shapes.
    for (const s of shapes) {
        if (s?.kind === "section") emitShape(s);
    }

    // 2. Paint connectors clipped to source/target shape outlines so arrowheads remain visible.
    for (const c of connectors) {
        const srcId = c?.source?.shape_id ?? c?.from;
        const tgtId = c?.target?.shape_id ?? c?.to;
        const src = shapeMap.get(srcId);
        const tgt = shapeMap.get(tgtId);
        if (!src || !tgt) continue;
        const srcCenter = {
            x: Number(src.box?.x ?? src.x ?? 0) + Number(src.box?.width ?? src.width ?? 140) / 2,
            y: Number(src.box?.y ?? src.y ?? 0) + Number(src.box?.height ?? src.height ?? 60) / 2,
        };
        const tgtCenter = {
            x: Number(tgt.box?.x ?? tgt.x ?? 0) + Number(tgt.box?.width ?? tgt.width ?? 140) / 2,
            y: Number(tgt.box?.y ?? tgt.y ?? 0) + Number(tgt.box?.height ?? tgt.height ?? 60) / 2,
        };
        const wps = Array.isArray(c.waypoints)
            ? c.waypoints
                .map((wp) => ({ x: Number(wp?.x), y: Number(wp?.y) }))
                .filter((wp) => Number.isFinite(wp.x) && Number.isFinite(wp.y))
            : [];
        const startAnchor = intersectDoodleShapeOutline(src, wps[0] ?? tgtCenter);
        const endAnchor = intersectDoodleShapeOutline(tgt, wps.at(-1) ?? srcCenter);
        const pts = [startAnchor, ...wps, endAnchor];
        const dash = c.line?.dashed || c.style === "dashed" ? ' stroke-dasharray="5,4"' : "";
        const polyPoints = pts.map((p) => `${p.x},${p.y}`).join(" ");
        svgParts.push(
            `<polyline class="doodle-connector" points="${polyPoints}" fill="none" stroke="var(--fg-muted)" stroke-width="1.75"${dash} marker-end="url(#doodle-arrow)" />`,
        );
        if (c.label) {
            const midIdx = Math.floor((pts.length - 1) / 2);
            const pA = pts[midIdx];
            const pB = pts[Math.min(pts.length - 1, midIdx + 1)];
            const mx = (pA.x + pB.x) / 2;
            const my = (pA.y + pB.y) / 2 - 6;
            svgParts.push(`<text x="${mx}" y="${my}" text-anchor="middle" fill="var(--fg-muted)" font-size="11">${esc(c.label)}</text>`);
        }
    }

    // 3. Paint non-section shapes above connectors.
    for (const s of shapes) {
        if (s && s.kind !== "section") emitShape(s);
    }

    svgParts.push(
        "</g>",
        "</svg>",
        '<div class="doodle-controls" role="toolbar" aria-label="Doodle viewport controls">',
        `<button type="button" class="doodle-control-btn" id="doodle-zoom-out" title="Zoom out" aria-label="Zoom out">${svgIcons.minus}</button>`,
        '<button type="button" class="doodle-control-btn doodle-zoom-readout" id="doodle-zoom-reset" title="Reset zoom to 100%" aria-label="Reset zoom to 100%">100%</button>',
        `<button type="button" class="doodle-control-btn" id="doodle-zoom-in" title="Zoom in" aria-label="Zoom in">${svgIcons.plus}</button>`,
        '<span class="doodle-controls-divider" aria-hidden="true"></span>',
        `<button type="button" class="doodle-control-btn" id="doodle-zoom-fit" title="Fit to view" aria-label="Fit to view">${svgIcons.fitView}</button>`,
        "</div>",
        "</div>",
    );
    return svgParts.join("");
}

const passageParagraphBreakTags = new Set([
    "P", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "TABLE", "HR",
]);
const passageInterBlockContainers = new Set([
    "DIV", "ARTICLE", "SECTION", "UL", "OL", "BLOCKQUOTE", "TABLE", "THEAD", "TBODY", "TR",
]);

function buildContainerPassageMap(containerEl, range = null, { trackSegments = false } = {}) {
    const startContainer = range?.startContainer ?? null;
    const startOffset = range?.startOffset ?? 0;
    const endContainer = range?.endContainer ?? null;
    const endOffset = range?.endOffset ?? 0;

    let buf = "";
    let selStart = null;
    let selEnd = null;
    const segments = [];

    function ensureTrailingNewlines(count) {
        if (!buf) return;
        let existing = 0;
        while (existing < buf.length && buf[buf.length - 1 - existing] === "\n") {
            existing++;
        }
        if (existing < count) {
            buf += "\n".repeat(count - existing);
        }
    }

    function isInterBlockContainer(node) {
        if (!node) return false;
        if (node === containerEl) return true;
        const tag = String(node.tagName || "").toUpperCase();
        return passageInterBlockContainers.has(tag);
    }

    function visit(node, inPre) {
        if (!node) return;
        if (node.nodeType === 3) {
            const rawVal = String(node.nodeValue ?? "");
            if (!inPre && rawVal.trim() === "" && isInterBlockContainer(node.parentNode)) {
                if (node === startContainer) selStart = buf.length;
                if (node === endContainer) selEnd = buf.length;
                return;
            }
            const bufStart = buf.length;
            if (node === startContainer) {
                const clamped = Math.max(0, Math.min(rawVal.length, Number(startOffset) || 0));
                selStart = bufStart + rawVal.slice(0, clamped).replace(/\r\n/g, "\n").length;
            }
            if (node === endContainer) {
                const clamped = Math.max(0, Math.min(rawVal.length, Number(endOffset) || 0));
                selEnd = bufStart + rawVal.slice(0, clamped).replace(/\r\n/g, "\n").length;
            }
            if (trackSegments) {
                const rawOffsets = [];
                let norm = "";
                for (let r = 0; r < rawVal.length; r++) {
                    if (rawVal[r] === "\r" && rawVal[r + 1] === "\n") {
                        rawOffsets.push(r);
                        norm += "\n";
                        r++;
                    } else {
                        rawOffsets.push(r);
                        norm += rawVal[r];
                    }
                }
                rawOffsets.push(rawVal.length);
                buf += norm;
                if (norm.length > 0) {
                    segments.push({
                        node,
                        bufStart,
                        bufEnd: buf.length,
                        rawOffsets,
                    });
                }
            } else {
                buf += rawVal.replace(/\r\n/g, "\n");
            }
            return;
        }
        if (node.nodeType !== 1) return;
        const tag = String(node.tagName || "").toUpperCase();
        if (tag === "INPUT" || tag === "BUTTON" || tag === "SCRIPT" || tag === "STYLE") {
            if (node === startContainer) selStart = buf.length;
            if (node === endContainer) selEnd = buf.length;
            return;
        }
        if (tag === "BR") {
            if (node === startContainer && startOffset === 0) selStart = buf.length;
            if (node === endContainer && endOffset === 0) selEnd = buf.length;
            buf += "\n";
            if (node === startContainer && startOffset > 0) selStart = buf.length;
            if (node === endContainer && endOffset > 0) selEnd = buf.length;
            return;
        }
        if ((tag === "TD" || tag === "TH") && buf.length > 0 && !buf.endsWith("\n") && !buf.endsWith("\t")) {
            buf += "\t";
        }
        const nextInPre = inPre || tag === "PRE";
        const children = Array.from(node.childNodes || []);
        for (let i = 0; i < children.length; i++) {
            if (node === startContainer && startOffset === i) selStart = buf.length;
            if (node === endContainer && endOffset === i) selEnd = buf.length;
            visit(children[i], nextInPre);
        }
        if (node === startContainer && startOffset >= children.length) selStart = buf.length;
        if (node === endContainer && endOffset >= children.length) selEnd = buf.length;

        if (node !== containerEl) {
            if (passageParagraphBreakTags.has(tag)) {
                ensureTrailingNewlines(2);
            } else if (tag === "LI" || tag === "TR" || tag === "DIV") {
                ensureTrailingNewlines(1);
            }
        }
    }

    visit(containerEl, false);
    return { buf, selStart, selEnd, segments };
}

export function extractPassageFromRange(containerEl, range, {
    contextChars = 32,
    maxQuoteChars = 4000,
} = {}) {
    if (!containerEl || !range || range.collapsed) return null;
    const { startContainer, endContainer } = range;
    if (!startContainer || !endContainer) return null;

    const { buf, selStart, selEnd } = buildContainerPassageMap(containerEl, range);
    if (selStart === null || selEnd === null || selEnd <= selStart) {
        return null;
    }

    const cleanTotalLen = buf.replace(/\n+$/, "").length;
    const boundedEnd = Math.min(selEnd, buf.length);
    const rawSelected = buf.slice(selStart, boundedEnd);
    const leadMatch = /^\s+/.exec(rawSelected);
    const lead = leadMatch ? leadMatch[0] : "";
    const afterLead = rawSelected.slice(lead.length);
    if (!afterLead) return null;
    const trailMatch = /\s+$/.exec(afterLead);
    const trail = trailMatch ? trailMatch[0] : "";
    const trimmedQuote = trail ? afterLead.slice(0, -trail.length) : afterLead;
    if (!trimmedQuote) return null;

    const exceedsLimit = trimmedQuote.length > maxQuoteChars;
    const quote = exceedsLimit
        ? trimmedQuote.slice(0, maxQuoteChars)
        : trimmedQuote;
    const beforeFull = buf.slice(0, selStart) + lead;
    const afterFull = (trail + buf.slice(boundedEnd, Math.max(boundedEnd, cleanTotalLen))).replace(/\n+$/, "");

    return {
        quote,
        prefix: contextChars > 0 ? beforeFull.slice(-contextChars) : "",
        suffix: contextChars > 0 ? afterFull.slice(0, contextChars) : "",
        ...(exceedsLimit ? { fullQuote: trimmedQuote, exceedsLimit: true } : {}),
    };
}

export function resolvePassageRangeInContainer(containerEl, passage, doc = globalThis.document) {
    if (!containerEl || !passage || typeof doc?.createRange !== "function") return null;
    const quote = String(passage.quote ?? "").replace(/\r\n/g, "\n");
    if (!quote.trim()) return null;
    const prefix = String(passage.prefix ?? "").replace(/\r\n/g, "\n");
    const suffix = String(passage.suffix ?? "").replace(/\r\n/g, "\n");

    const { buf, segments } = buildContainerPassageMap(containerEl, null, { trackSegments: true });
    if (!buf || segments.length === 0) return null;

    let bestIdx = -1;
    let bestScore = -1;
    let searchPos = 0;
    while ((searchPos = buf.indexOf(quote, searchPos)) !== -1) {
        let score = 0;
        if (prefix) {
            const actualBefore = buf.slice(Math.max(0, searchPos - prefix.length), searchPos);
            let p = 0;
            while (
                p < actualBefore.length &&
                p < prefix.length &&
                actualBefore[actualBefore.length - 1 - p] === prefix[prefix.length - 1 - p]
            ) {
                p++;
            }
            score += p;
            if (actualBefore === prefix) score += 1000;
        }
        if (suffix) {
            const afterPos = searchPos + quote.length;
            const actualAfter = buf.slice(afterPos, afterPos + suffix.length);
            let s = 0;
            while (s < actualAfter.length && s < suffix.length && actualAfter[s] === suffix[s]) {
                s++;
            }
            score += s;
            if (actualAfter === suffix) score += 1000;
        }
        if (score > bestScore) {
            bestScore = score;
            bestIdx = searchPos;
        }
        searchPos += 1;
    }

    if (bestIdx === -1) return null;
    const matchStart = bestIdx;
    const matchEnd = bestIdx + quote.length;

    const startSeg = segments.find((seg) => seg.bufEnd > matchStart);
    let endSeg = null;
    for (let i = segments.length - 1; i >= 0; i--) {
        if (segments[i].bufStart < matchEnd) {
            endSeg = segments[i];
            break;
        }
    }
    if (!startSeg || !endSeg) return null;

    const startNormIdx = Math.max(0, Math.min(startSeg.rawOffsets.length - 1, matchStart - startSeg.bufStart));
    const endNormIdx = Math.max(0, Math.min(endSeg.rawOffsets.length - 1, matchEnd - endSeg.bufStart));
    try {
        const range = doc.createRange();
        range.setStart(startSeg.node, startSeg.rawOffsets[startNormIdx]);
        range.setEnd(endSeg.node, endSeg.rawOffsets[endNormIdx]);
        return range.collapsed ? null : range;
    } catch {
        return null;
    }
}

export function formatSelectionChipLabel(quote, maxChars = 32) {
    const collapsed = String(quote ?? "").replace(/\s+/g, " ").trim();
    if (!collapsed) return "";
    const snippet = collapsed.length > maxChars
        ? `${collapsed.slice(0, maxChars).trimEnd()}…`
        : collapsed;
    return `Selected: "${snippet}"`;
}

export function formatMarkdownBlockquote(quote) {
    const normalized = String(quote ?? "").replace(/\r\n/g, "\n").trim();
    if (!normalized) return "";
    return normalized
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
}

function initViewerApp() {
    // Keep window.location.href untouched (never call history.replaceState) so Tauri's
    // ExtensionCanvas readiness check (window.location.href === expectedUrl) completes immediately.
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const token = hashParams.get("token") || "";

    const sidebarStorageKey = "noodle-canvas-sidebar-width";
    const defaultSidebarWidth = 240;
    const minSidebarWidth = 160;
    const maxSidebarWidth = 440;
    const compactRailThreshold = 120;
    const compactRailWidth = 48;

    const state = {
        overview: null,
        activeTargetUrl: "",
        selected: null,
        confirmedSelection: null,
        confirmedPassage: null,
        doc: null,
        htmlDoc: null,
        htmlViewMode: "preview",
        htmlFrameNonce: 0,
        doodleCleanup: null,
        pendingPassage: null,
        pendingSelectionRange: null,
        pointerSelecting: false,
        copyFeedbackTimer: null,
        contentCommitted: false,
        isEditing: false,
        editSession: null,
        unsavedDrafts: new Map(),
        savedLinkRange: null,
        savingTask: false,
        taskSaveId: 0,
        pendingRefreshAfterSave: false,
        hydratedSelection: false,
        hydratedTreeNoodleKey: null,
        collapsedSectionIds: new Set(),
        expandedDocIds: new Set(),
        collapsedDocIds: new Set(),
        lastAutoExpandedSelectionKey: null,
        userToggledSidebar: false,
        pendingSelectionSync: false,
        loadedContentKey: null,
        sidebarSignature: null,
        overviewGen: 0,
        contentGen: 0,
        loading: false,
        creatingDoc: false,
        togglingStar: false,
        renamingRow: null,
        contextMenu: null,
        deleteSectionDialog: null,
    };
    const activeSidebarMutations = new Set();
    const isMutatingSidebar = () => activeSidebarMutations.size > 0;

    const els = {
        appShell: document.getElementById("app-shell"),
        sidebar: document.getElementById("sidebar"),
        sidebarResizer: document.getElementById("sidebar-resizer"),
        sidebarCollapseBtn: document.getElementById("sidebar-collapse-btn"),
        sidebarExpandBtn: document.getElementById("sidebar-expand-btn"),
        sidebarNav: document.getElementById("sidebar-nav"),
        sidebarContextMenu: document.getElementById("sidebar-context-menu"),
        sidebarSubmenu: document.getElementById("sidebar-context-submenu"),
        sectionDeleteBackdrop: document.getElementById("section-delete-backdrop"),
        mainPane: document.getElementById("main-pane"),
        pageHeaderFrame: document.getElementById("page-header-frame"),
        pageHeaderIcon: document.getElementById("page-header-icon"),
        pageHeaderTitle: document.getElementById("page-header-title"),
        headerSelectionChip: document.getElementById("header-selection-chip"),
        headerSelectionChipLabel: document.getElementById("header-selection-chip-label"),
        clearSelectionChipBtn: document.getElementById("clear-selection-chip-btn"),
        pageEditActions: document.getElementById("page-edit-actions"),
        starPageBtn: document.getElementById("star-page-btn"),
        editorToolbarHost: document.getElementById("editor-toolbar-host"),
        contentContainer: document.getElementById("content-container"),
        selectionHandoffPill: document.getElementById("selection-handoff-pill"),
        selectionAddToChatBtn: document.getElementById("selection-add-to-chat-btn"),
        selectionCopyQuoteBtn: document.getElementById("selection-copy-quote-btn"),
        syncStatus: document.getElementById("sync-status"),
        syncDot: document.getElementById("sync-dot"),
        syncLabel: document.getElementById("sync-label"),
        refreshBtn: document.getElementById("refresh-btn"),
        externalLink: document.getElementById("external-link"),
    };

    function clampSidebarWidth(value) {
        const num = Number(value);
        if (!Number.isFinite(num)) return defaultSidebarWidth;
        return Math.max(minSidebarWidth, Math.min(maxSidebarWidth, Math.round(num)));
    }

    function isSidebarVisible() {
        return Boolean(els.sidebar && !els.sidebar.classList.contains("collapsed"));
    }

    let presencePoller = null;

    function applySidebarWidth(widthPx, persist = false) {
        const wasCompact = els.sidebar.classList.contains("compact-rail");
        const num = Number(widthPx);
        if (Number.isFinite(num) && num < compactRailThreshold) {
            els.sidebar.classList.add("compact-rail");
            document.documentElement.style.setProperty("--sidebar-width", `${compactRailWidth}px`);
            if (els.sidebarResizer) {
                els.sidebarResizer.setAttribute("aria-valuenow", String(compactRailWidth));
            }
            if (persist) {
                try {
                    window.localStorage.setItem(sidebarStorageKey, "compact");
                } catch {
                    // ignore storage errors
                }
            }
            return;
        }
        els.sidebar.classList.remove("compact-rail");
        const clamped = clampSidebarWidth(widthPx);
        document.documentElement.style.setProperty("--sidebar-width", `${clamped}px`);
        if (els.sidebarResizer) {
            els.sidebarResizer.setAttribute("aria-valuenow", String(clamped));
        }
        if (persist) {
            try {
                window.localStorage.setItem(sidebarStorageKey, String(clamped));
            } catch {
                // ignore storage errors
            }
            if (wasCompact && isSidebarVisible()) {
                presencePoller?.onSidebarExpanded();
            }
        }
    }

    try {
        const savedWidth = window.localStorage.getItem(sidebarStorageKey);
        if (savedWidth === "compact") {
            applySidebarWidth(compactRailWidth, false);
        } else if (savedWidth) {
            applySidebarWidth(Number(savedWidth), false);
        } else {
            applySidebarWidth(defaultSidebarWidth, false);
        }
    } catch {
        applySidebarWidth(defaultSidebarWidth, false);
    }

    function setSidebarCollapsed(collapsed) {
        if (syncSidebarCollapsedDom(els, collapsed)) {
            presencePoller?.onSidebarExpanded();
        }
        if (els.sidebar && state.deleteSectionDialog) {
            els.sidebar.inert = true;
        }
    }

    setSidebarCollapsed(els.sidebar.classList.contains("collapsed"));

    async function apiFetch(path, options = {}) {
        const headers = Object.assign({ "x-noodles-canvas-token": token }, options.headers || {});
        const response = await fetch(path, Object.assign({}, options, { headers }));
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const err = new Error(data.error || `Request failed (${response.status})`);
            err.status = response.status;
            err.data = data;
            throw err;
        }
        return data;
    }

    function setSyncState(mode, label) {
        const isIdle = !mode || label === "Live";
        if (els.syncStatus) {
            els.syncStatus.hidden = isIdle;
        }
        els.syncDot.className = "sync-dot" + (mode ? ` ${mode}` : "");
        els.syncLabel.textContent = label;
    }

    function interruptInFlightOverviewRefresh() {
        state.overviewGen++;
        if (state.loading) {
            state.loading = false;
            state.pendingRefreshAfterSave = true;
            return true;
        }
        return false;
    }

    function syncStarPageButton(docId, kind) {
        if (!els.starPageBtn) return;
        const canStar = Boolean(docId) && (kind === "doc" || kind === "overview");
        if (!canStar) {
            els.starPageBtn.hidden = true;
            els.starPageBtn.removeAttribute("data-star-doc-id");
            return;
        }
        const starsUnavailable = Boolean(state.overview && state.overview.starred_document_ids === null);
        const starredIds = getStarredDocumentIds(state.overview);
        const isStarred = !starsUnavailable && starredIds.includes(docId);
        const label = starsUnavailable
            ? "Starred pages temporarily unavailable"
            : isStarred
                ? "Unstar page"
                : "Star page";
        els.starPageBtn.hidden = false;
        els.starPageBtn.disabled = state.togglingStar || starsUnavailable;
        els.starPageBtn.setAttribute("data-star-doc-id", docId);
        els.starPageBtn.setAttribute("aria-pressed", String(isStarred));
        els.starPageBtn.setAttribute("aria-label", label);
        els.starPageBtn.setAttribute("title", label);
        els.starPageBtn.classList.toggle("is-starred", isStarred);
        els.starPageBtn.innerHTML = isStarred ? svgIcons.starFill : svgIcons.starOutline;
    }

    function teardownDoodleViewport() {
        if (typeof state.doodleCleanup === "function") {
            state.doodleCleanup();
            state.doodleCleanup = null;
        }
    }

    function setMainPaneFullBleed(isFullBleed) {
        const fullBleed = Boolean(isFullBleed);
        if (!fullBleed) {
            teardownDoodleViewport();
        }
        els.mainPane?.classList.toggle("is-full-bleed", fullBleed);
        els.contentContainer?.classList.toggle("is-full-bleed", fullBleed);
    }

    const persistentHighlightKey = "noodle-selected-passage";

    function clearPersistentPassageHighlight() {
        try {
            globalThis.CSS?.highlights?.delete?.(persistentHighlightKey);
        } catch {
            // ignore unsupported Highlight API environments
        }
    }

    function syncPersistentPassageHighlight(explicitRange = null) {
        const passage = state.confirmedPassage;
        const pendingWithoutPassage = state.pendingSelectionSync && !state.selected?.selectedPassage;
        if (
            state.isEditing ||
            pendingWithoutPassage ||
            (!explicitRange && (!passage || typeof passage.quote !== "string" || !passage.quote.trim())) ||
            !els.contentContainer
        ) {
            clearPersistentPassageHighlight();
            return;
        }
        if (!globalThis.CSS?.highlights || typeof globalThis.Highlight !== "function") {
            return;
        }
        try {
            let range = explicitRange;
            if (!range) {
                const bodyEls = els.contentContainer.querySelectorAll(
                    ".markdown-body:not(.wysiwyg-editor-surface):not(.section-empty-overview)",
                );
                for (const bodyEl of bodyEls) {
                    range = resolvePassageRangeInContainer(bodyEl, passage, document);
                    if (range && !range.collapsed) break;
                }
            }
            if (range && !range.collapsed) {
                globalThis.CSS.highlights.set(persistentHighlightKey, new globalThis.Highlight(range));
            } else {
                clearPersistentPassageHighlight();
            }
        } catch {
            clearPersistentPassageHighlight();
        }
    }

    function syncHeaderSelectionChip() {
        if (!els.headerSelectionChip || !els.headerSelectionChipLabel) {
            syncPersistentPassageHighlight();
            return;
        }
        const passage = state.confirmedPassage;
        if (!passage || typeof passage.quote !== "string" || !passage.quote.trim()) {
            els.headerSelectionChip.hidden = true;
            els.headerSelectionChipLabel.textContent = "";
            els.headerSelectionChip.removeAttribute("title");
            clearPersistentPassageHighlight();
            return;
        }
        const label = formatSelectionChipLabel(passage.quote, 32);
        const tooltipPreview = formatSelectionChipLabel(passage.quote, 120);
        els.headerSelectionChipLabel.textContent = label;
        els.headerSelectionChip.setAttribute("title", `${tooltipPreview} — queued for your next chat message`);
        els.headerSelectionChip.hidden = false;
        syncPersistentPassageHighlight();
    }

    function hideSelectionPill() {
        state.pendingPassage = null;
        state.pendingSelectionRange = null;
        if (els.selectionHandoffPill) {
            els.selectionHandoffPill.hidden = true;
        }
        if (els.selectionAddToChatBtn) {
            els.selectionAddToChatBtn.disabled = false;
            els.selectionAddToChatBtn.removeAttribute("title");
            const labelSpan = els.selectionAddToChatBtn.querySelector("span");
            if (labelSpan) labelSpan.textContent = "Add to chat";
        }
        if (state.copyFeedbackTimer !== null) {
            clearTimeout(state.copyFeedbackTimer);
            state.copyFeedbackTimer = null;
        }
        if (els.selectionCopyQuoteBtn) {
            els.selectionCopyQuoteBtn.classList.remove("is-copied");
            els.selectionCopyQuoteBtn.innerHTML = svgIcons.copy;
            els.selectionCopyQuoteBtn.setAttribute("title", "Copy Markdown quote");
            els.selectionCopyQuoteBtn.setAttribute("aria-label", "Copy Markdown quote");
        }
    }

    function resolveActiveReadableSelection() {
        if (
            state.isEditing ||
            !state.contentCommitted ||
            !state.loadedContentKey ||
            !els.contentContainer ||
            typeof window.getSelection !== "function"
        ) {
            return null;
        }
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
            return null;
        }
        const range = sel.getRangeAt(0);
        const startEl = range.startContainer?.nodeType === 1
            ? range.startContainer
            : range.startContainer?.parentElement;
        const endEl = range.endContainer?.nodeType === 1
            ? range.endContainer
            : range.endContainer?.parentElement;
        if (!startEl || !endEl) return null;
        const startBody = startEl.closest(".markdown-body");
        const endBody = endEl.closest(".markdown-body");
        if (!startBody || startBody !== endBody || !els.contentContainer.contains(startBody)) {
            return null;
        }
        if (
            startBody.closest(".is-editing") ||
            startBody.classList.contains("wysiwyg-editor-surface") ||
            startBody.classList.contains("section-empty-overview")
        ) {
            return null;
        }
        const passage = extractPassageFromRange(startBody, range);
        if (!passage) return null;
        return { range, passage };
    }

    function positionSelectionPill(range) {
        if (!els.selectionHandoffPill || !els.mainPane || !range) return;
        const rect = range.getBoundingClientRect();
        const paneRect = els.mainPane.getBoundingClientRect();
        const headerBottom = els.pageHeaderFrame
            ? els.pageHeaderFrame.getBoundingClientRect().bottom
            : paneRect.top + 44;

        if (
            (rect.width === 0 && rect.height === 0) ||
            rect.bottom < headerBottom ||
            rect.top > paneRect.bottom
        ) {
            els.selectionHandoffPill.hidden = true;
            return;
        }

        els.selectionHandoffPill.hidden = false;
        const pillRect = els.selectionHandoffPill.getBoundingClientRect();
        const pillW = pillRect.width || 136;
        const pillH = pillRect.height || 34;

        const centerX = rect.left + rect.width / 2;
        const minLeft = Math.max(8, paneRect.left + 8);
        const maxLeft = Math.max(minLeft, paneRect.right - pillW - 8);
        const left = Math.min(maxLeft, Math.max(minLeft, Math.round(centerX - pillW / 2)));

        let top = Math.round(rect.top - pillH - 8);
        if (top < headerBottom + 6) {
            top = Math.min(Math.round(paneRect.bottom - pillH - 8), Math.round(rect.bottom + 8));
        }

        els.selectionHandoffPill.style.left = `${left}px`;
        els.selectionHandoffPill.style.top = `${top}px`;
    }

    function updateSelectionPillFromDom() {
        const resolved = resolveActiveReadableSelection();
        if (!resolved) {
            hideSelectionPill();
            return;
        }
        state.pendingPassage = resolved.passage;
        state.pendingSelectionRange = resolved.range;
        if (els.selectionAddToChatBtn) {
            const tooLong = Boolean(resolved.passage.exceedsLimit);
            els.selectionAddToChatBtn.disabled = tooLong;
            const labelSpan = els.selectionAddToChatBtn.querySelector("span");
            if (tooLong) {
                if (labelSpan) labelSpan.textContent = "Over 4,000-char limit";
                els.selectionAddToChatBtn.setAttribute("title", "Selection exceeds the 4,000-character chat attachment limit. Use Copy Markdown quote instead.");
            } else {
                if (labelSpan) labelSpan.textContent = "Add to chat";
                els.selectionAddToChatBtn.removeAttribute("title");
            }
            if (els.selectionCopyQuoteBtn && !els.selectionCopyQuoteBtn.classList.contains("is-copied")) {
                const copyLabel = tooLong
                    ? "Copy Markdown quote (selection exceeds 4,000-character chat attachment limit)"
                    : "Copy Markdown quote";
                els.selectionCopyQuoteBtn.setAttribute("aria-label", copyLabel);
                els.selectionCopyQuoteBtn.setAttribute("title", copyLabel);
            }
        }
        positionSelectionPill(resolved.range);
    }

    function updatePageHeaderFrame({
        title = "",
        kind = "overview",
        pageType = "document",
        starrableDocId = null,
    } = {}) {
        if (els.mainPane) {
            els.mainPane.classList.toggle("is-editing", Boolean(state.isEditing));
        }
        if (!state.isEditing && els.editorToolbarHost) {
            els.editorToolbarHost.hidden = true;
            els.editorToolbarHost.innerHTML = "";
        }
        if (els.pageHeaderIcon) {
            els.pageHeaderIcon.innerHTML = renderPageHeaderIcon(kind, pageType);
        }
        if (els.pageHeaderTitle) {
            els.pageHeaderTitle.textContent = title;
        }
        if (els.pageEditActions) {
            if (state.isEditing) {
                els.pageEditActions.innerHTML = `
                    <button type="button" class="btn" id="cancel-edit-btn">Cancel</button>
                    <button type="button" class="btn btn-primary" id="save-edit-btn">Save</button>
                `;
            } else if (pageType === "html") {
                const isPreview = state.htmlViewMode !== "code";
                els.pageEditActions.innerHTML = `
                    <div class="segmented-control" role="group" aria-label="HTML page view">
                        <button type="button" class="segmented-control-btn${isPreview ? " active" : ""}" data-html-view-mode="preview" aria-pressed="${String(isPreview)}">Preview</button>
                        <button type="button" class="segmented-control-btn${!isPreview ? " active" : ""}" data-html-view-mode="code" aria-pressed="${String(!isPreview)}">Code</button>
                    </div>
                `;
            } else {
                els.pageEditActions.innerHTML = "";
            }
        }
        syncHeaderSelectionChip();
        syncStarPageButton(starrableDocId, kind);
    }

    function getNoodleStorageScope(overview = state.overview) {
        return overview?.noodle?.id || overview?.noodleUrl || "";
    }

    function readIdSetFromStorage(storageKey) {
        if (!storageKey) return new Set();
        try {
            const raw = window.localStorage.getItem(storageKey);
            if (!raw) return new Set();
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                return new Set(parsed.filter((item) => typeof item === "string" && item));
            }
        } catch {
            // ignore storage errors
        }
        return new Set();
    }

    function writeIdSetToStorage(storageKey, idSet) {
        if (!storageKey) return;
        try {
            window.localStorage.setItem(storageKey, JSON.stringify([...idSet]));
        } catch {
            // ignore storage errors
        }
    }

    function persistCollapsedSections() {
        const scope = getNoodleStorageScope();
        if (!scope) return;
        writeIdSetToStorage(`noodle-canvas-collapsed-sections:${scope}`, state.collapsedSectionIds);
    }

    function persistDocExpansion() {
        const scope = getNoodleStorageScope();
        if (!scope) return;
        writeIdSetToStorage(`noodle-canvas-expanded-docs:${scope}`, state.expandedDocIds);
        writeIdSetToStorage(`noodle-canvas-collapsed-docs:${scope}`, state.collapsedDocIds);
    }

    function autoExpandAncestorsForSelection(selection, docs = state.overview?.docs, { force = false } = {}) {
        if (!selection) return;
        const selectionKey = `${selection.kind || ""}:${selection.id || ""}`;
        if (!force && state.lastAutoExpandedSelectionKey === selectionKey) return;
        state.lastAutoExpandedSelectionKey = selectionKey;

        let changedSections = false;
        let changedDocs = false;
        if (selection.kind === "section" && selection.id) {
            if (state.collapsedSectionIds.delete(selection.id)) {
                changedSections = true;
            }
        } else if (selection.kind === "doc" && selection.id && Array.isArray(docs)) {
            const chain = collectContainerChainForDoc(docs, selection.id);
            for (const secId of chain.sectionIds) {
                if (state.collapsedSectionIds.delete(secId)) changedSections = true;
            }
            for (const docId of chain.docIds) {
                if (!state.expandedDocIds.has(docId)) {
                    state.expandedDocIds.add(docId);
                    changedDocs = true;
                }
                if (state.collapsedDocIds.delete(docId)) {
                    changedDocs = true;
                }
            }
        }
        if (changedSections) persistCollapsedSections();
        if (changedDocs) persistDocExpansion();
    }

    function hydrateCollapsedTreeState(overview, forceReset = false) {
        const scope = getNoodleStorageScope(overview);
        const isNewScope = scope && state.hydratedTreeNoodleKey !== scope;
        if (isNewScope) {
            state.hydratedTreeNoodleKey = scope;
            state.lastAutoExpandedSelectionKey = null;
            state.collapsedSectionIds = readIdSetFromStorage(`noodle-canvas-collapsed-sections:${scope}`);
            state.expandedDocIds = readIdSetFromStorage(`noodle-canvas-expanded-docs:${scope}`);
            state.collapsedDocIds = readIdSetFromStorage(`noodle-canvas-collapsed-docs:${scope}`);
        } else if (!scope && forceReset) {
            state.lastAutoExpandedSelectionKey = null;
            state.collapsedSectionIds = new Set();
            state.expandedDocIds = new Set();
            state.collapsedDocIds = new Set();
        } else if (forceReset) {
            state.lastAutoExpandedSelectionKey = null;
        }
    }

    function buildSidebar({ force = false } = {}) {
        const overview = state.overview;
        if (!overview) return;
        if (!force && state.renamingRow && document.getElementById("sidebar-inline-rename-input")) {
            return;
        }

        const nextHtml = renderSidebarNavHtml({
            overview,
            selected: state.selected,
            collapsedSectionIds: state.collapsedSectionIds,
            expandedDocIds: state.expandedDocIds,
            collapsedDocIds: state.collapsedDocIds,
            renamingRow: state.renamingRow,
        });
        if (!force && state.sidebarSignature === nextHtml) return;
        const navScrollTop = els.sidebarNav.scrollTop;
        const activeEl = document.activeElement;
        const focusedInNav = els.sidebarNav.contains(activeEl);
        const focusedCreateRoot = focusedInNav ? activeEl.hasAttribute("data-create-doc-root") : false;
        const focusedCreateParent = focusedInNav ? activeEl.getAttribute("data-create-doc-parent") : null;
        const focusedToggleSection = focusedInNav ? activeEl.getAttribute("data-toggle-section-id") : null;
        const focusedToggleDoc = focusedInNav ? activeEl.getAttribute("data-toggle-doc-children") : null;
        const focusedKind = focusedInNav ? activeEl.getAttribute("data-select-kind") : null;
        const focusedId = focusedInNav ? activeEl.getAttribute("data-select-id") : null;
        const focusedStarred = focusedInNav ? activeEl.hasAttribute("data-starred-item") : false;

        state.sidebarSignature = nextHtml;
        els.sidebarNav.innerHTML = nextHtml;
        els.sidebarNav.scrollTop = navScrollTop;

        if (focusedCreateRoot) {
            els.sidebarNav.querySelector("[data-create-doc-root]")?.focus({ preventScroll: true });
            return;
        }
        if (focusedCreateParent) {
            for (const btn of els.sidebarNav.querySelectorAll("[data-create-doc-parent]")) {
                if (btn.getAttribute("data-create-doc-parent") === focusedCreateParent) {
                    btn.focus({ preventScroll: true });
                    return;
                }
            }
        }

        if (focusedToggleSection) {
            for (const btn of els.sidebarNav.querySelectorAll("[data-toggle-section-id]")) {
                if (btn.getAttribute("data-toggle-section-id") === focusedToggleSection) {
                    btn.focus({ preventScroll: true });
                    return;
                }
            }
        }
        if (focusedToggleDoc) {
            for (const btn of els.sidebarNav.querySelectorAll("[data-toggle-doc-children]")) {
                if (btn.getAttribute("data-toggle-doc-children") === focusedToggleDoc) {
                    btn.focus({ preventScroll: true });
                    return;
                }
            }
        }
        if (focusedKind) {
            const buttons = [...els.sidebarNav.querySelectorAll("[data-select-kind]")];
            const exactMatch = buttons.find(
                (btn) =>
                    btn.getAttribute("data-select-kind") === focusedKind &&
                    (btn.getAttribute("data-select-id") || "") === (focusedId || "") &&
                    btn.hasAttribute("data-starred-item") === focusedStarred,
            );
            const fallbackMatch = exactMatch || buttons.find(
                (btn) =>
                    btn.getAttribute("data-select-kind") === focusedKind &&
                    (btn.getAttribute("data-select-id") || "") === (focusedId || ""),
            );
            if (fallbackMatch) {
                fallbackMatch.focus({ preventScroll: true });
            }
        }
    }

    let targetEpoch = 0;
    let queuedSelectionEntry = null;
    let selectionSyncLoop = null;
    let selectionSyncWaiters = [];

    function resetSelectionSyncForTargetChange() {
        targetEpoch++;
        queuedSelectionEntry = null;
        const abandoned = selectionSyncWaiters;
        selectionSyncWaiters = [];
        for (const w of abandoned) {
            w.resolve();
        }
    }

    function startSelectionSyncWorker() {
        if (selectionSyncLoop || queuedSelectionEntry === null) return;
        selectionSyncLoop = (async () => {
            while (queuedSelectionEntry !== null) {
                const entry = queuedSelectionEntry;
                const waiters = selectionSyncWaiters;
                queuedSelectionEntry = null;
                selectionSyncWaiters = [];
                if (entry.epoch !== targetEpoch) {
                    for (const w of waiters) w.resolve();
                    continue;
                }
                try {
                    await apiFetch("/api/select", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(entry.payload),
                    });
                    if (entry.epoch === targetEpoch) {
                        state.confirmedSelection = {
                            kind: entry.payload.kind,
                            ...(entry.payload.id ? { id: entry.payload.id } : {}),
                            ...(entry.payload.pageType ? { pageType: entry.payload.pageType } : {}),
                            ...(entry.payload.title ? { title: entry.payload.title } : {}),
                        };
                        state.confirmedPassage = entry.payload.selectedPassage
                            ? { ...entry.payload.selectedPassage }
                            : null;
                        syncHeaderSelectionChip();
                        if (queuedSelectionEntry === null && entry.contentGen === state.contentGen) {
                            state.pendingSelectionSync = false;
                        }
                    }
                    if (queuedSelectionEntry === null) {
                        selectionSyncLoop = null;
                    }
                    for (const w of waiters) w.resolve();
                } catch (error) {
                    if (entry.epoch === targetEpoch) {
                        state.pendingSelectionSync = true;
                    }
                    if (queuedSelectionEntry === null) {
                        selectionSyncLoop = null;
                    }
                    for (const w of waiters) w.reject(error);
                }
                if (!selectionSyncLoop && queuedSelectionEntry !== null) {
                    startSelectionSyncWorker();
                    return;
                }
            }
            selectionSyncLoop = null;
        })();
    }

    function notifySelection(selection, { pushAttachment = false } = {}) {
        if (!selection || !state.activeTargetUrl) return Promise.resolve();
        const noodleUrlValue = state.overview?.noodleUrl || "";
        const carryPush = Boolean(pushAttachment || queuedSelectionEntry?.payload?.pushAttachment);
        queuedSelectionEntry = {
            epoch: targetEpoch,
            contentGen: state.contentGen,
            payload: {
                kind: selection.kind,
                ...(selection.id ? { id: selection.id } : {}),
                ...(selection.kind === "doc" && selection.pageType ? { pageType: selection.pageType } : {}),
                ...(selection.title ? { title: selection.title } : {}),
                ...(selection.selectedPassage ? { selectedPassage: selection.selectedPassage } : {}),
                ...(selection.selectedPassage ? { pushAttachment: carryPush } : {}),
                targetUrl: state.activeTargetUrl,
                ...(noodleUrlValue ? { noodleUrl: noodleUrlValue } : {}),
            },
        };
        state.pendingSelectionSync = true;

        return new Promise((resolve, reject) => {
            selectionSyncWaiters.push({ resolve, reject });
            startSelectionSyncWorker();
        });
    }

    function hydrateSelectionFromOverview(overview, forceReset = false) {
        if (state.hydratedSelection && !forceReset && state.selected) {
            return;
        }
        state.hydratedSelection = true;
        const active = overview.activeSelection;
        if (
            active &&
            typeof active === "object" &&
            ["overview", "doc", "section", "decision", "decisions", "updates", "status_update"].includes(active.kind)
        ) {
            const rawPassage = active.selectedPassage ?? active.selected_passage;
            const restoredPassage = rawPassage && typeof rawPassage === "object" && typeof rawPassage.quote === "string" && rawPassage.quote.trim()
                ? {
                    quote: rawPassage.quote,
                    prefix: typeof rawPassage.prefix === "string" ? rawPassage.prefix : "",
                    suffix: typeof rawPassage.suffix === "string" ? rawPassage.suffix : "",
                }
                : null;
            state.confirmedPassage = restoredPassage;
            const baseSelected = {
                kind: active.kind,
                id: active.id || active.document_id || active.section_id || active.decision_id || active.status_update_id || null,
                pageType: active.pageType || active.page_type || (active.kind === "section" ? "section" : "document"),
                title: active.title || "",
            };
            state.confirmedSelection = { ...baseSelected };
            state.selected = {
                ...baseSelected,
                ...(restoredPassage ? { selectedPassage: restoredPassage } : {}),
            };
        } else if (overview.requestedDocumentId) {
            state.confirmedSelection = null;
            state.confirmedPassage = null;
            const matchedRequested = Array.isArray(overview.docs)
                ? overview.docs.find((d) => d?.id === overview.requestedDocumentId)
                : null;
            if (matchedRequested?.type === "section") {
                state.selected = {
                    kind: "section",
                    id: overview.requestedDocumentId,
                    pageType: "section",
                    title: matchedRequested.title || "",
                };
            } else {
                state.selected = {
                    kind: "doc",
                    id: overview.requestedDocumentId,
                    pageType: matchedRequested?.type || "document",
                    title: matchedRequested?.type === "section" ? "" : (matchedRequested?.title || ""),
                };
            }
        } else {
            state.confirmedSelection = null;
            state.confirmedPassage = null;
            state.selected = {
                kind: "overview",
                id: overview.noodle?.overview_document_id || null,
                pageType: "document",
                title: overview.noodle?.title || "",
            };
        }
        syncHeaderSelectionChip();
        if (overview.requestedDocumentId && !state.userToggledSidebar) {
            setSidebarCollapsed(true);
        }
    }

    function mountDoodleViewport(board) {
        teardownDoodleViewport();
        const viewportEl = document.getElementById("doodle-viewport");
        const cameraEl = document.getElementById("doodle-camera");
        if (!viewportEl || !cameraEl || viewportEl.classList.contains("is-empty")) {
            return;
        }
        const gridPatternEl = document.getElementById("doodle-dot-grid");
        const zoomOutBtn = document.getElementById("doodle-zoom-out");
        const zoomResetBtn = document.getElementById("doodle-zoom-reset");
        const zoomInBtn = document.getElementById("doodle-zoom-in");
        const zoomFitBtn = document.getElementById("doodle-zoom-fit");
        const bounds = computeDoodleBounds(board);

        let camera = { zoom: 1, panX: 0, panY: 0 };
        let userAdjusted = false;
        let activePointer = null;

        function getViewportCenter() {
            const w = viewportEl.clientWidth || 800;
            const h = viewportEl.clientHeight || 520;
            return { x: w / 2, y: h / 2 };
        }

        function applyCamera(nextCamera) {
            camera = {
                zoom: clampDoodleZoom(nextCamera.zoom),
                panX: Number.isFinite(nextCamera.panX) ? nextCamera.panX : 0,
                panY: Number.isFinite(nextCamera.panY) ? nextCamera.panY : 0,
            };
            const roundedPanX = Math.round(camera.panX * 100) / 100;
            const roundedPanY = Math.round(camera.panY * 100) / 100;
            const roundedZoom = Math.round(camera.zoom * 1000) / 1000;
            cameraEl.setAttribute("transform", `translate(${roundedPanX}, ${roundedPanY}) scale(${roundedZoom})`);
            if (gridPatternEl) {
                gridPatternEl.setAttribute("patternTransform", `translate(${roundedPanX}, ${roundedPanY}) scale(${roundedZoom})`);
            }
            viewportEl.setAttribute("data-zoom", String(roundedZoom));
            viewportEl.setAttribute("data-pan-x", String(roundedPanX));
            viewportEl.setAttribute("data-pan-y", String(roundedPanY));
            if (zoomResetBtn) {
                const pct = `${Math.round(camera.zoom * 100)}%`;
                zoomResetBtn.textContent = pct;
                zoomResetBtn.setAttribute("aria-label", `Reset zoom (${pct})`);
            }
            if (zoomOutBtn) {
                zoomOutBtn.disabled = camera.zoom <= DOODLE_MIN_ZOOM + 1e-4;
            }
            if (zoomInBtn) {
                zoomInBtn.disabled = camera.zoom >= DOODLE_MAX_ZOOM - 1e-4;
            }
        }

        function fitToView() {
            const w = viewportEl.clientWidth || 800;
            const h = viewportEl.clientHeight || 520;
            applyCamera(fitDoodleViewport(bounds, w, h, 48));
        }

        fitToView();

        let resizeObserver = null;
        if (typeof ResizeObserver === "function") {
            resizeObserver = new ResizeObserver(() => {
                if (!userAdjusted && viewportEl.clientWidth > 0 && viewportEl.clientHeight > 0) {
                    fitToView();
                }
            });
            resizeObserver.observe(viewportEl);
        }

        const onPointerDown = (event) => {
            if (event.target.closest(".doodle-controls")) return;
            if (event.button !== 0 && event.button !== 1) return;
            event.preventDefault();
            userAdjusted = true;
            viewportEl.focus({ preventScroll: true });
            activePointer = {
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                startPanX: camera.panX,
                startPanY: camera.panY,
            };
            viewportEl.classList.add("is-panning");
            if (typeof viewportEl.setPointerCapture === "function") {
                try {
                    viewportEl.setPointerCapture(event.pointerId);
                } catch {
                    // ignore synthetic pointer events without hardware capture
                }
            }
        };

        const onPointerMove = (event) => {
            if (!activePointer || event.pointerId !== activePointer.pointerId) return;
            const dx = event.clientX - activePointer.startX;
            const dy = event.clientY - activePointer.startY;
            applyCamera({
                zoom: camera.zoom,
                panX: activePointer.startPanX + dx,
                panY: activePointer.startPanY + dy,
            });
        };

        const finishPointerPan = (event) => {
            if (!activePointer) return;
            if (event && event.pointerId !== undefined && event.pointerId !== activePointer.pointerId) return;
            const pid = activePointer.pointerId;
            activePointer = null;
            viewportEl.classList.remove("is-panning");
            if (typeof viewportEl.releasePointerCapture === "function") {
                try {
                    viewportEl.releasePointerCapture(pid);
                } catch {
                    // ignore
                }
            }
        };

        const onWheel = (event) => {
            event.preventDefault();
            userAdjusted = true;
            const lineScale = event.deltaMode === 1 ? 16 : 1;
            const dx = (event.deltaX || 0) * lineScale;
            const dy = (event.deltaY || 0) * lineScale;
            if (event.ctrlKey || event.metaKey) {
                const rect = viewportEl.getBoundingClientRect();
                const focal = {
                    x: Number.isFinite(event.clientX) ? event.clientX - rect.left : getViewportCenter().x,
                    y: Number.isFinite(event.clientY) ? event.clientY - rect.top : getViewportCenter().y,
                };
                const clampedDelta = Math.max(-120, Math.min(120, dy));
                const factor = Math.exp(-clampedDelta * 0.004);
                applyCamera(zoomDoodleViewportAt(camera, camera.zoom * factor, focal));
            } else {
                applyCamera({
                    zoom: camera.zoom,
                    panX: camera.panX - dx,
                    panY: camera.panY - dy,
                });
            }
        };

        const onKeyDown = (event) => {
            if (event.ctrlKey || event.metaKey || event.altKey) {
                return;
            }
            if (event.target.closest(".doodle-controls") && (event.key === "Enter" || event.key === " ")) {
                return;
            }
            if (event.key === "+" || event.key === "=") {
                event.preventDefault();
                userAdjusted = true;
                applyCamera(zoomDoodleViewportAt(camera, stepDoodleZoom(camera.zoom, 1), getViewportCenter()));
            } else if (event.key === "-" || event.key === "_") {
                event.preventDefault();
                userAdjusted = true;
                applyCamera(zoomDoodleViewportAt(camera, stepDoodleZoom(camera.zoom, -1), getViewportCenter()));
            } else if (event.key === "0") {
                event.preventDefault();
                userAdjusted = true;
                applyCamera(zoomDoodleViewportAt(camera, 1, getViewportCenter()));
            } else if (event.key === "f" || event.key === "F") {
                event.preventDefault();
                userAdjusted = false;
                fitToView();
            } else if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "ArrowUp" || event.key === "ArrowDown") {
                event.preventDefault();
                userAdjusted = true;
                const step = 40;
                applyCamera({
                    zoom: camera.zoom,
                    panX: camera.panX + (event.key === "ArrowLeft" ? step : event.key === "ArrowRight" ? -step : 0),
                    panY: camera.panY + (event.key === "ArrowUp" ? step : event.key === "ArrowDown" ? -step : 0),
                });
            }
        };

        viewportEl.addEventListener("pointerdown", onPointerDown);
        viewportEl.addEventListener("pointermove", onPointerMove);
        viewportEl.addEventListener("pointerup", finishPointerPan);
        viewportEl.addEventListener("pointercancel", finishPointerPan);
        viewportEl.addEventListener("lostpointercapture", finishPointerPan);
        viewportEl.addEventListener("wheel", onWheel, { passive: false });
        viewportEl.addEventListener("keydown", onKeyDown);

        zoomOutBtn?.addEventListener("click", () => {
            userAdjusted = true;
            applyCamera(zoomDoodleViewportAt(camera, stepDoodleZoom(camera.zoom, -1), getViewportCenter()));
        });
        zoomInBtn?.addEventListener("click", () => {
            userAdjusted = true;
            applyCamera(zoomDoodleViewportAt(camera, stepDoodleZoom(camera.zoom, 1), getViewportCenter()));
        });
        zoomResetBtn?.addEventListener("click", () => {
            userAdjusted = true;
            if (Math.abs(camera.zoom - 1) < 0.001) {
                const center = getViewportCenter();
                applyCamera({
                    zoom: 1,
                    panX: center.x - (bounds.minX + bounds.width / 2),
                    panY: center.y - (bounds.minY + bounds.height / 2),
                });
            } else {
                applyCamera(zoomDoodleViewportAt(camera, 1, getViewportCenter()));
            }
        });
        zoomFitBtn?.addEventListener("click", () => {
            userAdjusted = false;
            fitToView();
        });

        state.doodleCleanup = () => {
            resizeObserver?.disconnect();
            viewportEl.removeEventListener("pointerdown", onPointerDown);
            viewportEl.removeEventListener("pointermove", onPointerMove);
            viewportEl.removeEventListener("pointerup", finishPointerPan);
            viewportEl.removeEventListener("pointercancel", finishPointerPan);
            viewportEl.removeEventListener("lostpointercapture", finishPointerPan);
            viewportEl.removeEventListener("wheel", onWheel);
            viewportEl.removeEventListener("keydown", onKeyDown);
        };
    }

    function renderHtmlDocumentSurface(doc, docId, previewUrl = "") {
        const overview = state.overview || {};
        const displayTitle = doc.title || overview.noodle?.title || "HTML Page";
        const selectedKind = state.selected?.kind || "doc";
        if (!state.htmlDoc || state.htmlDoc.id !== docId) {
            state.htmlViewMode = "preview";
        }
        state.htmlFrameNonce++;
        state.htmlDoc = {
            id: docId,
            title: displayTitle,
            html: String(doc.html ?? ""),
            previewUrl: typeof previewUrl === "string" ? previewUrl : "",
        };
        setMainPaneFullBleed(true);
        updatePageHeaderFrame({
            title: displayTitle,
            kind: selectedKind,
            pageType: "html",
            isEditableMarkdown: false,
            starrableDocId: docId || null,
        });
        els.contentContainer.innerHTML = renderHtmlPageView({
            html: state.htmlDoc.html,
            previewUrl: state.htmlDoc.previewUrl,
            title: displayTitle,
            viewMode: state.htmlViewMode,
            frameRev: state.htmlFrameNonce,
        });
    }

    function renderDocumentArticle(doc, docId, kind, { previewUrl = "" } = {}) {
        hideSelectionPill();
        const overview = state.overview || {};
        const displayTitle = doc.title || overview.noodle?.title || "Document";
        const selectedKind = state.selected?.kind || "doc";
        const isInteractiveDoc = kind === "document" && Boolean(docId);

        if (state.selected && state.selected.id === docId && !state.selected.title && displayTitle) {
            state.selected.title = displayTitle;
        }
        if (isInteractiveDoc) {
            state.doc = {
                id: docId,
                kind: "document",
                title: displayTitle,
                markdown: String(doc.markdown ?? ""),
                baseSequence: doc.base_sequence ?? doc.baseSequence ?? null,
                raw: doc,
            };
        } else {
            state.doc = null;
        }

        if (kind !== "html") {
            state.htmlDoc = null;
        }

        if (kind === "html") {
            renderHtmlDocumentSurface(doc, docId, previewUrl);
            return;
        }

        if (kind === "doodle") {
            setMainPaneFullBleed(true);
            updatePageHeaderFrame({
                title: displayTitle,
                kind: selectedKind,
                pageType: "doodle",
                isEditableMarkdown: false,
                starrableDocId: docId || null,
            });
            els.contentContainer.innerHTML = `<div id="doc-inline-banner" class="full-bleed-banner-slot"></div>${renderDoodleHtml(doc)}`;
            mountDoodleViewport(doc);
            return;
        }

        setMainPaneFullBleed(false);
        updatePageHeaderFrame({
            title: displayTitle,
            kind: selectedKind,
            pageType: "document",
            isEditableMarkdown: isInteractiveDoc,
            starrableDocId: docId || null,
        });

        const titleAttrs = isInteractiveDoc
            ? ' class="doc-title doc-editable-target" tabindex="0" aria-describedby="doc-edit-hint"'
            : ' class="doc-title"';
        const bodyAttrs = isInteractiveDoc
            ? ' class="markdown-body doc-editable-target" tabindex="0" aria-describedby="doc-edit-hint"'
            : ' class="markdown-body"';
        const bodyHtml = `<div${bodyAttrs}>${renderMarkdownToHtml(doc.markdown || "", { interactiveTasks: isInteractiveDoc })}</div>`;

        els.contentContainer.innerHTML = `
            <article>
                <header class="doc-header">
                    <h1${titleAttrs}>${esc(displayTitle)}</h1>
                </header>
                <div id="doc-inline-banner"></div>
                ${bodyHtml}
            </article>
        `;
        syncPersistentPassageHighlight();
    }

    function renderSectionArticle(section) {
        hideSelectionPill();
        setMainPaneFullBleed(false);
        const sectionId = section?.id || "";
        const displayTitle = section?.title || "Section";
        const isEditableSection = /^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$/.test(sectionId);
        state.htmlDoc = null;
        state.doc = isEditableSection ? {
            id: sectionId,
            kind: "section",
            title: displayTitle,
            markdown: String(section?.markdown ?? ""),
            baseSequence: section?.base_sequence ?? section?.baseSequence ?? null,
            raw: section,
        } : null;
        updatePageHeaderFrame({
            title: displayTitle,
            kind: "section",
            pageType: "section",
            starrableDocId: null,
        });
        els.contentContainer.innerHTML = renderSectionViewHtml({
            section,
            overview: state.overview,
            editable: isEditableSection,
        });
        syncPersistentPassageHighlight();
    }

    function updateEditModeBanners() {
        if (!state.isEditing || !state.editSession) return;
        const noticeSlot = document.getElementById("edit-notice-slot");
        const errorSlot = document.getElementById("edit-error-slot");
        if (noticeSlot) {
            if (state.editSession.remoteUpdatedSequence !== null) {
                const revText = state.editSession.remoteUpdatedSequence === "conflict"
                    ? ""
                    : ` (Rev ${esc(state.editSession.remoteUpdatedSequence)})`;
                noticeSlot.innerHTML = `
                    <div class="notice-banner" id="edit-remote-notice" role="status">
                        <span>This document was updated on GitHub${revText}. Reload before saving to avoid a conflict.</span>
                        <button type="button" class="btn" id="reload-latest-btn">Reload latest</button>
                    </div>
                `;
            } else {
                noticeSlot.innerHTML = "";
            }
        }
        if (errorSlot) {
            if (state.editSession.error) {
                errorSlot.innerHTML = `
                    <div class="error-banner" id="edit-error-banner" role="alert">
                        ${esc(state.editSession.error)}
                    </div>
                `;
            } else {
                errorSlot.innerHTML = "";
            }
        }
    }

    function autoResizeRawTextarea(textareaEl) {
        if (!textareaEl) return;
        const prevScrollTop = els.mainPane ? els.mainPane.scrollTop : 0;
        textareaEl.style.height = "auto";
        const nextHeight = Math.max(360, textareaEl.scrollHeight || 0);
        textareaEl.style.height = `${nextHeight}px`;
        if (els.mainPane) {
            els.mainPane.scrollTop = prevScrollTop;
        }
    }

    function closeHeadingMenu({ restoreFocus = false } = {}) {
        const menu = document.getElementById("toolbar-heading-menu");
        const trigger = document.getElementById("toolbar-heading-trigger");
        if (!menu || menu.hidden) return false;
        menu.hidden = true;
        if (trigger) trigger.setAttribute("aria-expanded", "false");
        if (restoreFocus) {
            const surfaceEl = document.getElementById("wysiwyg-editor-surface");
            if (surfaceEl) surfaceEl.focus();
            else trigger?.focus();
        }
        return true;
    }

    function closeLinkPopover({ restoreFocus = false } = {}) {
        const linkBar = document.getElementById("wysiwyg-link-bar");
        if (!linkBar || linkBar.hidden) return false;
        linkBar.hidden = true;
        if (restoreFocus) {
            document.getElementById("wysiwyg-editor-surface")?.focus();
        }
        return true;
    }

    function syncToolbarActiveState() {
        if (!state.isEditing || !state.editSession || state.editSession.mode !== "live" || !els.editorToolbarHost) return;
        const surfaceEl = document.getElementById("wysiwyg-editor-surface");
        const active = queryActiveToolbarState(surfaceEl);
        const headingTrigger = document.getElementById("toolbar-heading-trigger");
        if (headingTrigger) {
            headingTrigger.setAttribute("aria-pressed", String(/^H[1-6]$/.test(active.blockTag)));
        }
        const normalizedBlock = ["P", "H1", "H2", "H3"].includes(active.blockTag)
            ? active.blockTag
            : "";
        for (const itemEl of els.editorToolbarHost.querySelectorAll(".toolbar-heading-menu-item")) {
            const cmd = String(itemEl.getAttribute("data-wysiwyg-cmd") || "").toUpperCase();
            itemEl.setAttribute("aria-checked", String(cmd === normalizedBlock));
        }
        for (const btn of els.editorToolbarHost.querySelectorAll(".wysiwyg-tool-btn[data-wysiwyg-cmd]")) {
            if (!btn.hasAttribute("aria-pressed")) continue;
            const cmd = btn.getAttribute("data-wysiwyg-cmd");
            if (cmd && cmd in active) {
                btn.setAttribute("aria-pressed", String(Boolean(active[cmd])));
            }
        }
    }

    function renderActiveEditorToolbar() {
        if (!els.editorToolbarHost || !state.isEditing || !state.editSession) return;
        els.editorToolbarHost.innerHTML = renderWysiwygToolbarHtml({
            mode: state.editSession.mode || "live",
        });
        els.editorToolbarHost.hidden = false;
        syncToolbarActiveState();
    }

    function syncActiveEditorToSession() {
        if (!state.isEditing || !state.editSession) return;
        const titleEl = document.getElementById("edit-title-input");
        if (titleEl && state.editSession.titleDirty) {
            const rawTitle = "value" in titleEl && typeof titleEl.value === "string"
                ? titleEl.value
                : titleEl.textContent;
            state.editSession.title = String(rawTitle ?? "").replace(/[\r\n]+/g, " ").trim();
        }
        if (state.editSession.mode === "raw") {
            const rawEl = document.getElementById("raw-markdown-textarea");
            if (rawEl && state.editSession.rawDirty) {
                const rawVal = rawEl.value;
                state.editSession.markdown = state.editSession.initialMarkdown.includes("\r\n")
                    ? rawVal.replace(/\r?\n/g, "\r\n")
                    : rawVal;
                state.editSession.bodyDirty = true;
                state.editSession.rawDirty = false;
            }
        } else {
            const surfaceEl = document.getElementById("wysiwyg-editor-surface");
            if (surfaceEl && state.editSession.liveDomDirty) {
                const baselineMd = typeof surfaceEl._sourceMarkdown === "string"
                    ? surfaceEl._sourceMarkdown
                    : state.editSession.initialMarkdown;
                const serialized = serializeEditableDomToMarkdown(surfaceEl, { sourceMarkdown: baselineMd });
                const eol = state.editSession.initialMarkdown.includes("\r\n") ? "\r\n" : "\n";
                const normalizedSerialized = eol === "\r\n" ? serialized.replace(/\r?\n/g, "\r\n") : serialized;
                const trailingMatch = /(?:\r?\n)+$/.exec(baselineMd);
                const baselineSuffix = trailingMatch
                    ? (eol === "\r\n" ? trailingMatch[0].replace(/\r?\n/g, "\r\n") : trailingMatch[0].replace(/\r\n/g, "\n"))
                    : "";
                const strippedBody = normalizedSerialized.replace(/(?:\r?\n)+$/, "");
                state.editSession.markdown = strippedBody ? strippedBody + baselineSuffix : "";
                state.editSession.bodyDirty = true;
                state.editSession.liveDomDirty = false;
            }
        }
    }

    function persistActiveDraftIfDirty() {
        if (!state.isEditing || !state.editSession) return;
        syncActiveEditorToSession();
        const isDirty = state.editSession.title !== state.editSession.initialTitle ||
            state.editSession.markdown !== state.editSession.initialMarkdown;
        if (isDirty) {
            state.unsavedDrafts.set(state.editSession.docId, {
                ...state.editSession,
                liveDomDirty: false,
                rawDirty: false,
                saving: false,
            });
        } else {
            state.unsavedDrafts.delete(state.editSession.docId);
        }
    }

    function baselineEditorSurfaceBlocks(surfaceEl, renderedMarkdown) {
        if (!surfaceEl) return;
        surfaceEl._sourceMarkdown = renderedMarkdown;
        for (const block of Array.from(surfaceEl.children || surfaceEl.childNodes || [])) {
            if (block?.nodeType === 1 && typeof block.setAttribute === "function") {
                block.setAttribute("data-md-clean-sig", block.innerHTML);
                block.removeAttribute?.("data-md-dirty");
            }
        }
    }

    function renderEditorBodyMount(mode) {
        const mountEl = document.getElementById("edit-body-mount");
        if (!mountEl || !state.editSession) return null;
        if (mode === "raw") {
            mountEl.innerHTML = '<textarea class="raw-markdown-editor" id="raw-markdown-textarea" aria-label="Raw Markdown content" spellcheck="false"></textarea>';
            const rawEl = document.getElementById("raw-markdown-textarea");
            if (rawEl) {
                rawEl.value = state.editSession.markdown;
                state.editSession.rawDirty = false;
                autoResizeRawTextarea(rawEl);
            }
            return rawEl;
        }
        const renderedBody = renderMarkdownToHtml(state.editSession.markdown, {
            interactiveTasks: true,
            includeBlockLines: true,
            includeSourceSpans: true,
        }) || "<p><br></p>";
        mountEl.innerHTML = `<div class="markdown-body wysiwyg-editor-surface" id="wysiwyg-editor-surface" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Document content" spellcheck="true">${renderedBody}</div>`;
        const surfaceEl = document.getElementById("wysiwyg-editor-surface");
        state.editSession.liveDomDirty = false;
        if (surfaceEl) {
            baselineEditorSurfaceBlocks(surfaceEl, state.editSession.markdown);
        }
        return surfaceEl;
    }

    function switchEditorMode(nextMode, { focusEditor = true } = {}) {
        if (!state.isEditing || !state.editSession || state.editSession.saving) return;
        const normalizedMode = nextMode === "raw" ? "raw" : "live";
        if (state.editSession.mode === normalizedMode) {
            if (focusEditor) {
                const currentBodyEl = normalizedMode === "raw"
                    ? document.getElementById("raw-markdown-textarea")
                    : document.getElementById("wysiwyg-editor-surface");
                currentBodyEl?.focus();
            }
            return;
        }
        syncActiveEditorToSession();
        state.savedLinkRange = null;
        state.editSession.mode = normalizedMode;
        persistActiveDraftIfDirty();
        renderActiveEditorToolbar();
        const bodyEl = renderEditorBodyMount(normalizedMode);
        if (focusEditor && bodyEl) {
            bodyEl.focus();
        }
    }

    function enterEditMode(existingDraft = null, { focusTarget = "body" } = {}) {
        if (!state.doc || !state.doc.id || state.savingTask) return;
        hideSelectionPill();
        if (typeof window.getSelection === "function") {
            window.getSelection()?.removeAllRanges();
        }
        setMainPaneFullBleed(false);
        const savedDraft = existingDraft || state.unsavedDrafts.get(state.doc.id);
        const docKind = state.doc.kind || (state.selected?.kind === "section" ? "section" : "document");
        state.isEditing = true;
        state.editSession = savedDraft ? {
            ...savedDraft,
            docKind: savedDraft.docKind || docKind,
            mode: savedDraft.mode === "raw" ? "raw" : "live",
            liveDomDirty: false,
            rawDirty: false,
            saving: false,
            remoteUpdatedSequence: (state.doc.baseSequence !== undefined &&
                state.doc.baseSequence !== null &&
                String(state.doc.baseSequence) !== String(savedDraft.baseSequence))
                ? String(state.doc.baseSequence)
                : savedDraft.remoteUpdatedSequence,
        } : {
            docId: state.doc.id,
            docKind,
            mode: "live",
            initialTitle: state.doc.title,
            initialMarkdown: state.doc.markdown,
            title: state.doc.title,
            titleDirty: false,
            markdown: state.doc.markdown,
            bodyDirty: false,
            liveDomDirty: false,
            rawDirty: false,
            baseSequence: state.doc.baseSequence,
            remoteUpdatedSequence: null,
            error: null,
            saving: false,
        };

        updatePageHeaderFrame({
            title: state.editSession.title,
            kind: docKind === "section" ? "section" : (state.selected?.kind || "doc"),
            pageType: docKind === "section" ? "section" : "document",
            starrableDocId: docKind === "section" ? null : (state.editSession.docId || null),
        });
        renderActiveEditorToolbar();

        els.contentContainer.innerHTML = `
            <article class="doc-article is-editing" id="edit-container">
                <header class="doc-header">
                    <h1 class="doc-title wysiwyg-title-editable" id="edit-title-input" contenteditable="true" role="textbox" aria-label="Document title" spellcheck="true">${esc(state.editSession.title)}</h1>
                </header>
                <div id="edit-notice-slot"></div>
                <div id="edit-error-slot"></div>
                <div id="edit-body-mount"></div>
            </article>
        `;

        updateEditModeBanners();
        const bodyEl = renderEditorBodyMount(state.editSession.mode);
        const targetEl = focusTarget === "title"
            ? document.getElementById("edit-title-input")
            : bodyEl;
        if (targetEl) {
            targetEl.focus();
        }
    }

    function cancelEditMode() {
        if (state.editSession?.saving) return;
        const hadRemoteUpdate = Boolean(state.editSession?.remoteUpdatedSequence);
        const docKind = state.editSession?.docKind || state.doc?.kind || "document";
        if (state.editSession?.docId) {
            state.unsavedDrafts.delete(state.editSession.docId);
        }
        state.isEditing = false;
        state.editSession = null;
        state.savedLinkRange = null;
        if (hadRemoteUpdate) {
            state.loadedContentKey = null;
            refreshAll({ preserveScroll: true });
            return;
        }
        if (state.doc) {
            const restoredDoc = {
                ...(state.doc.raw || {}),
                id: state.doc.id,
                title: state.doc.title,
                markdown: state.doc.markdown,
                base_sequence: state.doc.baseSequence,
            };
            if (docKind === "section") {
                renderSectionArticle(restoredDoc);
            } else {
                renderDocumentArticle(restoredDoc, state.doc.id, "document");
            }
        }
    }

    function applyUpdatedTitleInSidebar(docId, updatedTitle) {
        if (!updatedTitle || !state.overview) return;
        const isOverviewDoc = Boolean(state.overview.noodle?.overview_document_id && state.overview.noodle.overview_document_id === docId);
        if (isOverviewDoc) {
            if (state.overview.noodle) {
                state.overview.noodle.title = updatedTitle;
            }
            const headerTitleEl = document.getElementById("header-title");
            if (headerTitleEl) headerTitleEl.textContent = updatedTitle;
            document.title = updatedTitle;
        }
        if (Array.isArray(state.overview.docs)) {
            const match = state.overview.docs.find((d) => d.id === docId);
            if (match) {
                match.title = updatedTitle;
            }
        }
        if (state.selected && (state.selected.id === docId || (state.selected.kind === "overview" && isOverviewDoc))) {
            state.selected.title = updatedTitle;
        }
        buildSidebar();
    }

    function setEditorBusy(busy) {
        const titleEl = document.getElementById("edit-title-input");
        const surfaceEl = document.getElementById("wysiwyg-editor-surface");
        const rawEl = document.getElementById("raw-markdown-textarea");
        const saveBtn = document.getElementById("save-edit-btn");
        const cancelBtn = document.getElementById("cancel-edit-btn");
        const linkInput = document.getElementById("wysiwyg-link-input");
        const linkApply = document.getElementById("wysiwyg-link-apply");
        const linkCancel = document.getElementById("wysiwyg-link-cancel");
        if (saveBtn) saveBtn.disabled = busy;
        if (cancelBtn) cancelBtn.disabled = busy;
        if (linkInput) linkInput.disabled = busy;
        if (linkApply) linkApply.disabled = busy;
        if (linkCancel) linkCancel.disabled = busy;
        if (rawEl) rawEl.disabled = busy;
        if (titleEl) titleEl.setAttribute("contenteditable", String(!busy));
        if (surfaceEl) {
            surfaceEl.setAttribute("contenteditable", String(!busy));
            for (const inputEl of surfaceEl.querySelectorAll("input, button, select, textarea")) {
                inputEl.disabled = busy;
            }
        }
        for (const btn of document.querySelectorAll(".wysiwyg-tool-btn, .segmented-radio-item")) {
            btn.disabled = busy;
        }
    }

    async function saveEditMode() {
        if (!state.isEditing || !state.editSession || state.editSession.saving) return;
        closeHeadingMenu();
        closeLinkPopover();
        syncActiveEditorToSession();

        const submittedSession = state.editSession;
        if (submittedSession.remoteUpdatedSequence !== null) {
            submittedSession.error = "This document was updated elsewhere. Reload before saving your changes.";
            updateEditModeBanners();
            setSyncState("error", "Conflict");
            return;
        }

        const nextTitle = String(submittedSession.title ?? "").trim();
        if (!nextTitle) {
            submittedSession.error = "Document title cannot be empty.";
            updateEditModeBanners();
            return;
        }

        const docId = submittedSession.docId;
        const docKind = submittedSession.docKind || "document";
        const submittedMarkdown = submittedSession.markdown;
        const markdownChanged = submittedSession.bodyDirty &&
            submittedMarkdown !== submittedSession.initialMarkdown;
        const titleChanged = nextTitle !== submittedSession.initialTitle;

        if (!markdownChanged && !titleChanged) {
            state.unsavedDrafts.delete(docId);
            cancelEditMode();
            return;
        }

        if (
            markdownChanged &&
            (submittedSession.baseSequence === undefined || submittedSession.baseSequence === null || String(submittedSession.baseSequence).trim() === "")
        ) {
            submittedSession.error = "Document revision is unavailable. Reload before saving markdown changes.";
            updateEditModeBanners();
            setSyncState("error", "Error");
            return;
        }

        submittedSession.saving = true;
        submittedSession.error = null;
        interruptInFlightOverviewRefresh();
        const saveContentGen = ++state.contentGen;
        updateEditModeBanners();
        setEditorBusy(true);
        setSyncState("syncing", "Saving");

        let saveSucceeded = false;
        try {
            const operation = markdownChanged
                ? buildMarkdownPassageEdit(submittedSession.initialMarkdown, submittedMarkdown)
                : undefined;
            const requestBody = {
                documentId: docId,
                ...(markdownChanged ? {
                    expectedBaseSequence: submittedSession.baseSequence,
                    operation,
                } : {}),
                ...(titleChanged ? { title: nextTitle } : {}),
            };
            const result = await apiFetch("/api/doc", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(requestBody),
            });
            const serverDoc = result?.doc || result?.document || {};
            const updatedDoc = {
                ...(state.doc?.raw || {}),
                id: docId,
                title: nextTitle,
                markdown: markdownChanged ? submittedMarkdown : submittedSession.initialMarkdown,
                base_sequence: submittedSession.baseSequence,
                ...serverDoc,
            };
            if (!updatedDoc.title) {
                updatedDoc.title = nextTitle;
            }
            if (!result?.titleWarning && titleChanged) {
                applyUpdatedTitleInSidebar(docId, updatedDoc.title);
            }
            if (result?.titleWarning) {
                submittedSession.initialMarkdown = String(updatedDoc.markdown ?? submittedMarkdown);
                submittedSession.markdown = submittedSession.initialMarkdown;
                submittedSession.bodyDirty = false;
                submittedSession.liveDomDirty = false;
                submittedSession.rawDirty = false;
                if (state.editSession === submittedSession) {
                    renderEditorBodyMount(submittedSession.mode);
                }
                if (updatedDoc.base_sequence !== undefined && updatedDoc.base_sequence !== null) {
                    submittedSession.baseSequence = updatedDoc.base_sequence;
                }
                const cachedDraft = state.unsavedDrafts.get(docId);
                if (cachedDraft) {
                    cachedDraft.initialMarkdown = submittedSession.initialMarkdown;
                    cachedDraft.baseSequence = submittedSession.baseSequence;
                    if (cachedDraft.markdown === submittedMarkdown) {
                        cachedDraft.bodyDirty = false;
                    }
                }
                if (state.doc && state.doc.id === docId) {
                    state.doc = {
                        ...state.doc,
                        markdown: submittedSession.initialMarkdown,
                        baseSequence: submittedSession.baseSequence,
                        raw: { ...(state.doc.raw || {}), ...updatedDoc },
                    };
                }
                submittedSession.saving = false;
                submittedSession.error = result.titleWarning;
                if (state.editSession === submittedSession) {
                    setEditorBusy(false);
                    persistActiveDraftIfDirty();
                    updateEditModeBanners();
                    setSyncState("error", "Error");
                }
                return;
            }
            const cachedDraft = state.unsavedDrafts.get(docId);
            if (cachedDraft) {
                if (cachedDraft.title === nextTitle && cachedDraft.markdown === submittedMarkdown) {
                    state.unsavedDrafts.delete(docId);
                } else {
                    cachedDraft.initialTitle = updatedDoc.title;
                    cachedDraft.initialMarkdown = String(updatedDoc.markdown ?? submittedMarkdown);
                    cachedDraft.baseSequence = updatedDoc.base_sequence ?? cachedDraft.baseSequence;
                }
            }
            if (state.editSession !== submittedSession || saveContentGen !== state.contentGen) {
                if (state.doc && state.doc.id === docId) {
                    state.doc = {
                        ...state.doc,
                        title: updatedDoc.title,
                        markdown: String(updatedDoc.markdown ?? ""),
                        baseSequence: updatedDoc.base_sequence ?? updatedDoc.baseSequence ?? state.doc.baseSequence,
                        raw: updatedDoc,
                    };
                }
                setSyncState("", "Live");
                saveSucceeded = true;
                return;
            }
            state.unsavedDrafts.delete(docId);
            state.isEditing = false;
            state.editSession = null;
            state.savedLinkRange = null;
            if (docKind === "section") {
                const directChildren = Array.isArray(state.overview?.docs)
                    ? state.overview.docs.filter((d) => d && d.type !== "section" && (d.parent_id === docId || (!d.parent_id && d.section_id === docId)))
                    : [];
                state.loadedContentKey = `section:${JSON.stringify(updatedDoc)}:${JSON.stringify(directChildren)}`;
                renderSectionArticle(updatedDoc);
            } else {
                state.loadedContentKey = `document:${JSON.stringify(updatedDoc)}`;
                renderDocumentArticle(updatedDoc, docId, "document");
            }
            setSyncState("", "Live");
            saveSucceeded = true;
        } catch (error) {
            submittedSession.saving = false;
            submittedSession.error = error.message || "Could not save changes.";
            if (error?.status === 409 && submittedSession.remoteUpdatedSequence === null) {
                submittedSession.remoteUpdatedSequence = "conflict";
            }
            if (state.editSession !== submittedSession) return;
            setEditorBusy(false);
            persistActiveDraftIfDirty();
            updateEditModeBanners();
            setSyncState("error", error?.status === 409 ? "Conflict" : "Error");
        } finally {
            submittedSession.saving = false;
            if (state.pendingRefreshAfterSave) {
                state.pendingRefreshAfterSave = false;
                if (saveSucceeded) {
                    state.loadedContentKey = null;
                    refreshAll({ preserveScroll: true });
                }
            }
        }
    }

    function handleToolbarCommand(cmd) {
        if (!state.isEditing || !state.editSession || state.editSession.saving || state.editSession.mode === "raw") return;
        const surfaceEl = document.getElementById("wysiwyg-editor-surface");
        if (!surfaceEl) return;

        executeWysiwygCommand(cmd, {
            surfaceEl,
            onOpenLinkBar(savedRange) {
                closeHeadingMenu();
                state.savedLinkRange = savedRange;
                const linkBar = document.getElementById("wysiwyg-link-bar");
                const linkInput = document.getElementById("wysiwyg-link-input");
                if (linkBar) {
                    linkBar.hidden = false;
                    if (linkInput) {
                        linkInput.value = "";
                        linkInput.focus();
                    }
                }
            },
            onMutated() {
                state.editSession.liveDomDirty = true;
                state.editSession.bodyDirty = true;
                persistActiveDraftIfDirty();
                syncToolbarActiveState();
            },
        });
    }

    function applyLinkFromToolbar() {
        if (!state.isEditing || !state.editSession || state.editSession.saving) return;
        const linkBar = document.getElementById("wysiwyg-link-bar");
        const linkInput = document.getElementById("wysiwyg-link-input");
        const surfaceEl = document.getElementById("wysiwyg-editor-surface");
        const rawUrl = String(linkInput?.value ?? "").trim();
        if (linkBar) linkBar.hidden = true;
        if (!rawUrl || !surfaceEl) return;

        const safeUrl = sanitizeLinkUrl(rawUrl);
        if (!safeUrl) return;
        const mdHref = encodeMarkdownDestination(rawUrl);

        surfaceEl.focus();
        const sel = window.getSelection();
        if (state.savedLinkRange && sel) {
            sel.removeAllRanges();
            sel.addRange(state.savedLinkRange);
        }
        const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
        const a = document.createElement("a");
        a.setAttribute("href", safeUrl);
        a.setAttribute("data-md-href", mdHref);
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
        a.textContent = (range && range.toString()) ? range.toString() : rawUrl;
        if (range) {
            markBlockDirty(range.startContainer, surfaceEl);
            range.deleteContents();
            range.insertNode(a);
        } else {
            surfaceEl.appendChild(a);
        }
        markBlockDirty(a, surfaceEl);
        state.savedLinkRange = null;
        state.editSession.liveDomDirty = true;
        state.editSession.bodyDirty = true;
        persistActiveDraftIfDirty();
        syncToolbarActiveState();
    }

    function renderDecisionsListView(overview) {
        hideSelectionPill();
        setMainPaneFullBleed(false);
        state.doc = null;
        state.htmlDoc = null;
        const webUrl = overview?.noodle?.html_url || overview?.noodleUrl || "https://noodles.github.com";
        els.externalLink.href = webUrl;
        updatePageHeaderFrame({
            title: "Decisions",
            kind: "decisions",
            pageType: "decisions",
        });
        els.contentContainer.innerHTML = renderDecisionsListHtml(overview);
    }

    function renderUpdatesListView(overview) {
        hideSelectionPill();
        setMainPaneFullBleed(false);
        state.doc = null;
        state.htmlDoc = null;
        const webUrl = overview?.noodle?.html_url || overview?.noodleUrl || "https://noodles.github.com";
        els.externalLink.href = webUrl;
        updatePageHeaderFrame({
            title: "Updates",
            kind: "updates",
            pageType: "updates",
        });
        els.contentContainer.innerHTML = renderUpdatesListHtml(overview);
    }

    async function loadSelectedContent({ preserveScroll = true, gen = state.contentGen } = {}) {
        const overview = state.overview;
        if (!overview || !state.selected) return false;

        const scrollTop = preserveScroll ? els.mainPane.scrollTop : 0;
        const selected = state.selected;

        if (selected.kind === "decisions") {
            const payloadKey = `decisions-list:${JSON.stringify(overview.decisions || [])}`;
            if (preserveScroll && state.loadedContentKey === payloadKey) return true;
            state.loadedContentKey = payloadKey;
            renderDecisionsListView(overview);
            if (preserveScroll) els.mainPane.scrollTop = scrollTop;
            return true;
        }

        if (selected.kind === "updates") {
            const updatesUnavailable = overview.statusUpdates === null && !Array.isArray(overview.status_updates);
            const updatesList = overview.statusUpdates || overview.status_updates || [];
            const payloadKey = updatesUnavailable ? "updates-list:unavailable" : `updates-list:${JSON.stringify(updatesList)}`;
            if (preserveScroll && state.loadedContentKey === payloadKey) return true;
            state.loadedContentKey = payloadKey;
            renderUpdatesListView(overview);
            if (preserveScroll) els.mainPane.scrollTop = scrollTop;
            return true;
        }

        if (selected.kind === "section" && selected.id) {
            const docs = Array.isArray(overview.docs) ? overview.docs : [];
            const sectionMeta = docs.find((d) => d?.id === selected.id) || {};
            const data = await apiFetch(`/api/doc?id=${encodeURIComponent(selected.id)}&type=section`);
            if (gen !== state.contentGen) return false;
            const fetchedSection = data?.document || {};
            const mergedSection = {
                ...sectionMeta,
                ...fetchedSection,
                id: selected.id,
                title: fetchedSection.title || sectionMeta.title || selected.title || "Section",
                status: fetchedSection.status ?? sectionMeta.status ?? null,
                target_date: fetchedSection.target_date ?? sectionMeta.target_date ?? null,
                color: fetchedSection.color ?? sectionMeta.color ?? null,
            };
            if (state.isEditing && state.editSession && state.editSession.docId === selected.id) {
                const incomingBaseSeq = mergedSection.base_sequence ?? mergedSection.baseSequence;
                if (
                    incomingBaseSeq !== undefined &&
                    incomingBaseSeq !== null &&
                    String(incomingBaseSeq) !== String(state.editSession.baseSequence)
                ) {
                    state.editSession.remoteUpdatedSequence = String(incomingBaseSeq);
                    updateEditModeBanners();
                }
                return true;
            }
            const directChildren = docs.filter(
                (d) => d && d.type !== "section" && (d.parent_id === selected.id || (!d.parent_id && d.section_id === selected.id)),
            );
            const payloadKey = `section:${JSON.stringify(mergedSection)}:${JSON.stringify(directChildren)}`;
            if (preserveScroll && state.loadedContentKey === payloadKey) return true;
            state.loadedContentKey = payloadKey;

            const baseNoodleWeb = (overview.noodle?.html_url || overview.noodleUrl || "https://noodles.github.com").replace(/\/$/, "");
            els.externalLink.href = `${baseNoodleWeb}/documents/${encodeURIComponent(selected.id)}`;
            renderSectionArticle(mergedSection);
            if (state.doc && state.unsavedDrafts.has(selected.id)) {
                enterEditMode(state.unsavedDrafts.get(selected.id));
            }
            if (preserveScroll) els.mainPane.scrollTop = scrollTop;
            return true;
        }

        if (selected.kind === "status_update" && selected.id) {
            const data = await apiFetch(`/api/status-update?id=${encodeURIComponent(selected.id)}`);
            if (gen !== state.contentGen) return false;
            const upd = data.statusUpdate || data.status_update || {};
            const payloadKey = `status-update:${JSON.stringify(upd)}`;
            if (preserveScroll && state.loadedContentKey === payloadKey) return true;
            state.loadedContentKey = payloadKey;
            hideSelectionPill();
            setMainPaneFullBleed(false);
            state.doc = null;
            state.htmlDoc = null;

            const webUrl = overview.noodle?.html_url || overview.noodleUrl || "https://noodles.github.com";
            els.externalLink.href = webUrl;
            updatePageHeaderFrame({
                title: upd.title || "Status Update",
                kind: "status_update",
                pageType: "status_update",
            });
            const authorLogin = upd.author?.login || upd.user?.login || "";
            const dateLabel = upd.created_at || upd.updated_at || upd.target_date || "";
            els.contentContainer.innerHTML = `
                <article>
                    <header class="doc-header">
                        <h1 class="doc-title">${esc(upd.title || "Status Update")}</h1>
                        <div class="doc-meta">
                            ${renderBadgeStatus(upd.status)}
                            ${authorLogin ? `<span>By @${esc(authorLogin)}</span>` : ""}
                            ${dateLabel ? `<span>${esc(dateLabel)}</span>` : ""}
                        </div>
                    </header>
                    <div class="markdown-body">${renderMarkdownToHtml(upd.markdown ?? upd.body ?? "")}</div>
                </article>
            `;
            syncPersistentPassageHighlight();
            if (preserveScroll) els.mainPane.scrollTop = scrollTop;
            return true;
        }

        if (selected.kind === "decision" && selected.id) {
            const data = await apiFetch(`/api/decision?id=${encodeURIComponent(selected.id)}`);
            if (gen !== state.contentGen) return false;
            const dec = data.decision || {};
            const rawEntries = data.entries ?? data.sub_decisions ?? dec.entries ?? dec.sub_decisions;
            const entries = Array.isArray(rawEntries) ? rawEntries : [];
            const payloadKey = `decision:${JSON.stringify(dec)}:${JSON.stringify(entries)}`;
            if (preserveScroll && state.loadedContentKey === payloadKey) return true;
            state.loadedContentKey = payloadKey;
            hideSelectionPill();
            setMainPaneFullBleed(false);
            state.doc = null;
            state.htmlDoc = null;

            const webUrl = overview.noodle?.html_url || overview.noodleUrl || "https://noodles.github.com";
            els.externalLink.href = webUrl;
            updatePageHeaderFrame({
                title: dec.title || "Decision",
                kind: "decision",
                pageType: "decision",
            });
            els.contentContainer.innerHTML = renderDecisionDetailHtml(dec, entries);
            syncPersistentPassageHighlight();
            if (preserveScroll) els.mainPane.scrollTop = scrollTop;
            return true;
        }

        let docId = selected.id;
        let pageType = selected.pageType || "document";
        const docs = Array.isArray(overview.docs) ? overview.docs : [];

        if (selected.kind === "overview" || !docId) {
            docId = overview.noodle?.overview_document_id || null;
            pageType = "document";
        } else {
            const matchedDoc = docs.find((d) => d.id === docId);
            if (matchedDoc?.type) {
                pageType = matchedDoc.type;
            }
        }

        if (!docId) {
            const desc = overview.noodle?.description;
            const payloadKey = `empty-overview:${overview.noodle?.title || ""}:${desc || ""}`;
            if (preserveScroll && state.loadedContentKey === payloadKey) return true;
            state.loadedContentKey = payloadKey;
            hideSelectionPill();
            setMainPaneFullBleed(false);
            state.doc = null;
            state.htmlDoc = null;
            const webUrl = overview.noodle?.html_url || overview.noodleUrl || "https://noodles.github.com";
            els.externalLink.href = webUrl;
            const fallbackTitle = overview.noodle?.title || "Noodle / Doc";
            updatePageHeaderFrame({
                title: fallbackTitle,
                kind: "overview",
                pageType: "document",
            });
            els.contentContainer.innerHTML = `
                <article>
                    <header class="doc-header">
                        <h1 class="doc-title">${esc(fallbackTitle)}</h1>
                    </header>
                    <div class="markdown-body">${desc ? renderMarkdownToHtml(desc) : '<div class="empty-state">Select a page from the sidebar to view its content.</div>'}</div>
                </article>
            `;
            return true;
        }

        const result = await apiFetch(`/api/doc?id=${encodeURIComponent(docId)}&type=${encodeURIComponent(pageType)}`);
        if (gen !== state.contentGen) return false;
        const doc = result.document || {};

        if (state.isEditing && state.editSession && state.editSession.docId === docId) {
            const incomingBaseSeq = doc.base_sequence ?? doc.baseSequence;
            if (
                incomingBaseSeq !== undefined &&
                incomingBaseSeq !== null &&
                String(incomingBaseSeq) !== String(state.editSession.baseSequence)
            ) {
                state.editSession.remoteUpdatedSequence = String(incomingBaseSeq);
                updateEditModeBanners();
            }
            return true;
        }

        const payloadKey = `${result.kind}:${JSON.stringify(doc)}`;
        if (preserveScroll && state.loadedContentKey === payloadKey) return true;
        state.loadedContentKey = payloadKey;

        const baseNoodleWeb = (overview.noodle?.html_url || overview.noodleUrl || "https://noodles.github.com").replace(/\/$/, "");
        els.externalLink.href = selected.kind === "overview"
            ? baseNoodleWeb
            : `${baseNoodleWeb}/documents/${encodeURIComponent(docId)}`;

        renderDocumentArticle(doc, docId, result.kind, { previewUrl: result.previewUrl || "" });
        if (result.kind === "document" && state.unsavedDrafts.has(docId)) {
            enterEditMode(state.unsavedDrafts.get(docId));
        }
        if (preserveScroll) els.mainPane.scrollTop = scrollTop;
        return true;
    }

    let focusRefreshController = null;

    function isRenamingOrMenuOpen() {
        return Boolean(
            state.renamingRow ||
            (els.sidebarContextMenu && !els.sidebarContextMenu.hidden) ||
            (els.sectionDeleteBackdrop && !els.sectionDeleteBackdrop.hidden),
        );
    }

    async function refreshAll({
        preserveScroll = true,
        announceSelection = false,
        forceRehydrateSelection = false,
        quiet = false,
    } = {}) {
        if ((state.savingTask || state.editSession?.saving || state.togglingStar || isMutatingSidebar()) && !forceRehydrateSelection) {
            state.pendingRefreshAfterSave = true;
            return;
        }
        state.pendingRefreshAfterSave = false;
        const overviewGen = ++state.overviewGen;
        const contentGen = ++state.contentGen;
        state.loading = true;
        if (!quiet || els.syncDot?.classList.contains("error")) {
            setSyncState("syncing", "Syncing");
        }
        try {
            const overview = await apiFetch("/api/noodle");
            if (overviewGen !== state.overviewGen) return;
            if (Array.isArray(overview.agentParticipations)) {
                presencePoller?.invalidateInFlight();
            }
            const prevOverview = state.overview;
            const targetUrlChanged = Boolean(
                prevOverview?.targetUrl &&
                overview.targetUrl &&
                prevOverview.targetUrl !== overview.targetUrl,
            );
            const shouldRehydrateTarget = forceRehydrateSelection || targetUrlChanged;
            if (targetUrlChanged) {
                activeSidebarMutations.clear();
                closeSidebarContextMenu();
                closeSectionDeleteDialog();
                state.renamingRow = null;
                persistActiveDraftIfDirty();
                resetSelectionSyncForTargetChange();
                hideSelectionPill();
                setMainPaneFullBleed(false);
                state.confirmedSelection = null;
                state.confirmedPassage = null;
                syncHeaderSelectionChip();
                state.isEditing = false;
                state.editSession = null;
                state.savedLinkRange = null;
                state.doc = null;
                state.htmlDoc = null;
                state.contentCommitted = false;
                state.loadedContentKey = null;
            }
            if (prevOverview && prevOverview.noodle?.id && prevOverview.noodle.id === overview.noodle?.id) {
                if (overview.statusUpdates === null && Array.isArray(prevOverview.statusUpdates)) {
                    overview.statusUpdates = prevOverview.statusUpdates;
                }
                if (overview.agentParticipations === null && Array.isArray(prevOverview.agentParticipations)) {
                    overview.agentParticipations = prevOverview.agentParticipations;
                }
                if (overview.starred_document_ids === null && Array.isArray(prevOverview.starred_document_ids)) {
                    overview.starred_document_ids = prevOverview.starred_document_ids;
                }
            }
            state.overview = overview;
            state.activeTargetUrl = overview.targetUrl || overview.noodleUrl || "";
            const noodleTitle = overview.noodle?.title || "Noodle / Doc";
            document.title = noodleTitle;

            hydrateCollapsedTreeState(overview, shouldRehydrateTarget);
            hydrateSelectionFromOverview(overview, shouldRehydrateTarget);

            if (state.selected.kind === "overview" && overview.noodle?.overview_document_id) {
                state.selected.id = overview.noodle.overview_document_id;
                state.selected.title = noodleTitle;
            } else if ((state.selected.kind === "doc" || state.selected.kind === "section") && state.selected.id) {
                const found = (overview.docs || []).find((d) => d.id === state.selected.id);
                if (found) {
                    if (found.type === "section") {
                        state.selected.kind = "section";
                        state.selected.pageType = "section";
                    } else {
                        state.selected.pageType = found.type || "document";
                    }
                    state.selected.title = found.title || "";
                }
            }

            autoExpandAncestorsForSelection(state.selected, overview.docs);
            buildSidebar();
            if (state.selected && (state.selected.kind === "doc" || state.selected.kind === "overview")) {
                syncStarPageButton(state.selected.id || null, state.selected.kind);
            }
            if (contentGen !== state.contentGen) return;
            const committed = await loadSelectedContent({ preserveScroll, gen: contentGen });
            if (!committed || contentGen !== state.contentGen) return;
            state.contentCommitted = true;

            if (announceSelection || state.pendingSelectionSync || targetUrlChanged) {
                await notifySelection(state.selected);
                if (contentGen !== state.contentGen) return;
            }

            setSyncState("", "Live");
            focusRefreshController?.markRefreshCompleted();
        } catch (error) {
            if (overviewGen !== state.overviewGen) return;
            if (contentGen !== state.contentGen) return;
            setSyncState("error", "Offline");
            if (!state.isEditing) {
                setMainPaneFullBleed(false);
                state.contentCommitted = false;
                state.loadedContentKey = null;
                els.contentContainer.innerHTML = `
                    <div class="error-banner" role="alert">
                        <strong>Could not load Noodle:</strong> ${esc(error.message || "Unknown error")}
                    </div>
                `;
            }
        } finally {
            if (overviewGen === state.overviewGen) {
                state.loading = false;
            }
        }
    }

    async function handleSelectItem({ kind, id, pageType = "document", title = "", source }) {
        if (!state.overview) return;
        const gen = ++state.contentGen;
        const prevSelected = state.selected ? { ...state.selected } : null;
        persistActiveDraftIfDirty();
        hideSelectionPill();
        if (typeof window.getSelection === "function") {
            window.getSelection()?.removeAllRanges();
        }
        state.isEditing = false;
        state.editSession = null;
        state.savedLinkRange = null;
        state.taskSaveId++;
        state.savingTask = false;
        state.pendingRefreshAfterSave = false;
        state.doc = null;
        state.htmlDoc = null;
        state.contentCommitted = false;
        state.selected = { kind, id, pageType, title, ...(source ? { source } : {}) };
        state.pendingSelectionSync = true;
        state.loadedContentKey = null;
        autoExpandAncestorsForSelection(state.selected, state.overview.docs, { force: true });
        updatePageHeaderFrame({
            title,
            kind,
            pageType,
            isEditableMarkdown: false,
            starrableDocId: (kind === "doc" || kind === "overview") ? id : null,
        });
        buildSidebar();
        try {
            setSyncState("syncing", "Loading");
            const committed = await loadSelectedContent({ preserveScroll: false, gen });
            if (!committed || gen !== state.contentGen) return;
            state.contentCommitted = true;
        } catch (error) {
            if (gen !== state.contentGen) return;
            if (prevSelected) {
                state.selected = prevSelected;
                buildSidebar();
            }
            setMainPaneFullBleed(false);
            state.contentCommitted = false;
            state.loadedContentKey = null;
            setSyncState("error", "Error");
            els.contentContainer.innerHTML = `
                <div class="error-banner" role="alert">
                    <strong>Could not load page:</strong> ${esc(error.message || "Unknown error")}
                </div>
            `;
            return;
        }
        try {
            await notifySelection(state.selected);
            if (gen !== state.contentGen) return;
            setSyncState("", "Live");
        } catch {
            if (gen !== state.contentGen) return;
            setSyncState("error", "Error");
        }
    }

    async function handleCreateDoc(parentDocumentId = null) {
        if (!state.overview || state.creatingDoc) return;
        const originScope = getNoodleStorageScope(state.overview);
        const expectedTargetUrl = state.overview?.targetUrl || null;
        state.creatingDoc = true;
        persistActiveDraftIfDirty();
        setSyncState("syncing", "Creating");
        try {
            const response = await apiFetch("/api/docs", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    title: "Untitled",
                    type: "document",
                    parent_document_id: parentDocumentId || null,
                    ...(expectedTargetUrl ? { expectedTargetUrl } : {}),
                }),
            });
            if (!state.overview || getNoodleStorageScope(state.overview) !== originScope) {
                return;
            }
            const created = response?.document || response?.doc || response || {};
            const createdId = created.id || null;
            const createdTitle = created.title || "Untitled";
            const createdType = created.type || "document";

            if (parentDocumentId) {
                const existingDocs = Array.isArray(state.overview?.docs) ? state.overview.docs : [];
                const parentRecord = existingDocs.find((d) => d?.id === parentDocumentId);
                let changedSections = false;
                let changedDocs = false;
                if (parentRecord?.type === "section") {
                    if (state.collapsedSectionIds.delete(parentDocumentId)) changedSections = true;
                } else {
                    if (state.collapsedSectionIds.delete(parentDocumentId)) changedSections = true;
                    if (!state.expandedDocIds.has(parentDocumentId)) {
                        state.expandedDocIds.add(parentDocumentId);
                        changedDocs = true;
                    }
                    if (state.collapsedDocIds.delete(parentDocumentId)) changedDocs = true;
                }
                if (parentRecord) {
                    const chain = collectContainerChainForDoc(existingDocs, parentDocumentId);
                    for (const secId of chain.sectionIds) {
                        if (state.collapsedSectionIds.delete(secId)) changedSections = true;
                    }
                    for (const docId of chain.docIds) {
                        if (!state.expandedDocIds.has(docId)) {
                            state.expandedDocIds.add(docId);
                            changedDocs = true;
                        }
                        if (state.collapsedDocIds.delete(docId)) changedDocs = true;
                    }
                }
                if (changedSections) persistCollapsedSections();
                if (changedDocs) persistDocExpansion();
            }

            if (createdId) {
                persistActiveDraftIfDirty();
                hideSelectionPill();
                state.isEditing = false;
                state.editSession = null;
                state.savedLinkRange = null;
                state.taskSaveId++;
                state.savingTask = false;
                state.pendingRefreshAfterSave = false;
                state.doc = null;
                state.htmlDoc = null;
                state.selected = {
                    kind: "doc",
                    id: createdId,
                    pageType: createdType,
                    title: createdTitle,
                    source: "pages",
                };
                syncHeaderSelectionChip();
                state.hydratedSelection = true;
                state.loadedContentKey = null;
                state.pendingSelectionSync = true;
            }

            await refreshAll({ preserveScroll: false, announceSelection: Boolean(createdId) });
        } catch (error) {
            if (!state.overview || getNoodleStorageScope(state.overview) !== originScope) {
                return;
            }
            setSyncState("error", "Error");
            const bannerHost = document.getElementById("doc-inline-banner") || els.contentContainer;
            if (bannerHost) {
                const bannerHtml = `
                    <div class="error-banner" role="alert">
                        <strong>Could not create page:</strong> ${esc(error.message || "Unknown error")}
                    </div>
                `;
                if (bannerHost.id === "doc-inline-banner") {
                    bannerHost.innerHTML = bannerHtml;
                } else {
                    bannerHost.insertAdjacentHTML("afterbegin", bannerHtml);
                }
            }
        } finally {
            state.creatingDoc = false;
        }
    }

    function surfaceActionError(prefix, error) {
        setSyncState("error", error?.status === 409 ? "Conflict" : "Error");
        const bannerHost = document.getElementById("doc-inline-banner") || els.contentContainer;
        if (!bannerHost) return;
        const bannerHtml = `
            <div class="error-banner" role="alert">
                <strong>${esc(prefix)}:</strong> ${esc(error?.message || "Unknown error")}
            </div>
        `;
        if (bannerHost.id === "doc-inline-banner") {
            bannerHost.innerHTML = bannerHtml;
        } else {
            bannerHost.querySelector(".error-banner")?.remove();
            bannerHost.insertAdjacentHTML("afterbegin", bannerHtml);
        }
    }

    async function handleToggleStar(explicitDocId = null) {
        if (!state.overview || state.togglingStar) return;
        const docId = explicitDocId || els.starPageBtn?.getAttribute("data-star-doc-id");
        if (!docId) return;
        const originScope = getNoodleStorageScope(state.overview);
        const expectedTargetUrl = state.overview?.targetUrl || "";
        const currentlyStarred = getStarredDocumentIds(state.overview).includes(docId);
        const interruptedRefresh = interruptInFlightOverviewRefresh();
        state.togglingStar = true;
        if (els.starPageBtn) els.starPageBtn.disabled = true;
        let starSucceeded = false;
        let scopeChanged = false;
        try {
            const query = expectedTargetUrl ? `?expectedTargetUrl=${encodeURIComponent(expectedTargetUrl)}` : "";
            const response = await apiFetch(`/api/starred-docs/${encodeURIComponent(docId)}${query}`, {
                method: currentlyStarred ? "DELETE" : "PUT",
            });
            if (!state.overview || getNoodleStorageScope(state.overview) !== originScope) {
                scopeChanged = true;
                return;
            }
            const nextStarredIds = Array.isArray(response?.starred_document_ids)
                ? response.starred_document_ids
                : Array.isArray(response?.starredDocumentIds)
                    ? response.starredDocumentIds
                    : currentlyStarred
                        ? getStarredDocumentIds(state.overview).filter((id) => id !== docId)
                        : [...getStarredDocumentIds(state.overview), docId];
            state.overview.starred_document_ids = nextStarredIds;
            if ("starredDocumentIds" in state.overview) {
                state.overview.starredDocumentIds = nextStarredIds;
            }
            if (currentlyStarred && state.selected?.source === "starred" && state.selected?.id === docId) {
                state.selected.source = "pages";
            }
            buildSidebar({ force: true });
            if (interruptedRefresh && !state.pendingRefreshAfterSave) {
                setSyncState("", "Live");
            }
            starSucceeded = true;
        } catch (error) {
            if (!state.overview || getNoodleStorageScope(state.overview) !== originScope) {
                scopeChanged = true;
                return;
            }
            surfaceActionError("Could not update star", error);
        } finally {
            state.togglingStar = false;
            const currentKind = state.selected?.kind || "overview";
            const currentDocId = (currentKind === "doc" || currentKind === "overview")
                ? (state.selected?.id || null)
                : null;
            syncStarPageButton(currentDocId, currentKind);
            if (!scopeChanged && state.pendingRefreshAfterSave && !state.savingTask && !state.editSession?.saving) {
                state.pendingRefreshAfterSave = false;
                if (starSucceeded) {
                    refreshAll({ preserveScroll: true });
                }
            }
        }
    }

    const sectionStatusMenuOptions = [
        { value: "planned", label: "Planned" },
        { value: "in_progress", label: "In progress" },
        { value: "at_risk", label: "At risk" },
        { value: "complete", label: "Complete" },
        { value: "", label: "No status" },
    ];

    const sectionColorMenuOptions = [
        { value: "blue", label: "Blue", swatchClass: "swatch-blue" },
        { value: "green", label: "Green", swatchClass: "swatch-green" },
        { value: "yellow", label: "Yellow", swatchClass: "swatch-yellow" },
        { value: "orange", label: "Orange", swatchClass: "swatch-orange" },
        { value: "red", label: "Red", swatchClass: "swatch-red" },
        { value: "purple", label: "Purple", swatchClass: "swatch-purple" },
        { value: "gray", label: "Gray", swatchClass: "swatch-gray" },
        { value: "", label: "No color", swatchClass: "swatch-none" },
    ];

    function resolveSidebarItemWebUrl(kind, id) {
        const overview = state.overview || {};
        const baseNoodleWeb = (overview.noodle?.html_url || overview.noodleUrl || "https://noodles.github.com").replace(/\/$/, "");
        if (kind === "overview" || (overview.noodle?.overview_document_id && id === overview.noodle.overview_document_id)) {
            return baseNoodleWeb;
        }
        const matched = Array.isArray(overview.docs) ? overview.docs.find((d) => d?.id === id) : null;
        if (typeof matched?.html_url === "string" && /^https:\/\//i.test(matched.html_url)) {
            return matched.html_url;
        }
        return id ? `${baseNoodleWeb}/documents/${encodeURIComponent(id)}` : baseNoodleWeb;
    }

    function closeSidebarSubmenu() {
        if (!els.sidebarSubmenu) return;
        els.sidebarSubmenu.hidden = true;
        els.sidebarSubmenu.innerHTML = "";
        els.sidebarSubmenu.removeAttribute("data-submenu-kind");
        if (els.sidebarContextMenu) {
            for (const btn of els.sidebarContextMenu.querySelectorAll("[data-menu-submenu]")) {
                btn.setAttribute("aria-expanded", "false");
            }
        }
    }

    function clearSidebarOpenRowHighlights() {
        if (!els.sidebarNav) return;
        for (const row of els.sidebarNav.querySelectorAll(".has-open-menu")) {
            row.classList.remove("has-open-menu");
        }
        for (const btn of els.sidebarNav.querySelectorAll('.nav-row-more-btn[aria-expanded="true"]')) {
            btn.setAttribute("aria-expanded", "false");
        }
    }

    function closeSidebarContextMenu({ restoreFocus = false } = {}) {
        closeSidebarSubmenu();
        clearSidebarOpenRowHighlights();
        const prevMenu = state.contextMenu;
        state.contextMenu = null;
        if (els.sidebarContextMenu) {
            els.sidebarContextMenu.hidden = true;
            els.sidebarContextMenu.innerHTML = "";
        }
        if (restoreFocus && prevMenu?.triggerEl?.isConnected && typeof prevMenu.triggerEl.focus === "function") {
            prevMenu.triggerEl.focus({ preventScroll: true });
        }
    }

    function positionFloatingMenu(menuEl, { x, y }) {
        if (!menuEl) return;
        menuEl.style.left = "0px";
        menuEl.style.top = "0px";
        const rect = menuEl.getBoundingClientRect();
        const vw = window.innerWidth || 800;
        const vh = window.innerHeight || 600;
        const menuW = rect.width || 200;
        const menuH = rect.height || 180;
        const clampedX = Math.max(8, Math.min(vw - menuW - 8, Math.round(x)));
        const clampedY = Math.max(8, Math.min(vh - menuH - 8, Math.round(y)));
        menuEl.style.left = `${clampedX}px`;
        menuEl.style.top = `${clampedY}px`;
    }

    function openSidebarSubmenu(submenuKind, triggerBtn, { focusFirst = false } = {}) {
        if (!els.sidebarSubmenu || !state.contextMenu || !state.overview) return;
        const sectionId = state.contextMenu.id;
        const sectionRecord = (state.overview.docs || []).find((d) => d?.id === sectionId && d.type === "section") || {};
        closeSidebarSubmenu();
        triggerBtn.setAttribute("aria-expanded", "true");
        els.sidebarSubmenu.setAttribute("data-submenu-kind", submenuKind);

        if (submenuKind === "status") {
            const currentStatus = sectionRecord.status ? String(sectionRecord.status) : "";
            els.sidebarSubmenu.setAttribute("aria-label", "Section status");
            els.sidebarSubmenu.innerHTML = sectionStatusMenuOptions.map((opt) => {
                const checked = opt.value === currentStatus;
                return `
                    <button type="button" class="context-menu-item" role="menuitemradio" aria-checked="${String(checked)}" data-section-status="${esc(opt.value)}">
                        <span class="context-menu-check" aria-hidden="true">${svgIcons.check}</span>
                        <span class="context-menu-label">${esc(opt.label)}</span>
                    </button>
                `;
            }).join("");
        } else if (submenuKind === "color") {
            const currentColor = sectionRecord.color ? String(sectionRecord.color) : "";
            els.sidebarSubmenu.setAttribute("aria-label", "Section color");
            els.sidebarSubmenu.innerHTML = sectionColorMenuOptions.map((opt) => {
                const checked = opt.value === currentColor;
                return `
                    <button type="button" class="context-menu-item" role="menuitemradio" aria-checked="${String(checked)}" data-section-color="${esc(opt.value)}">
                        <span class="context-menu-check" aria-hidden="true">${svgIcons.check}</span>
                        <span class="color-swatch-dot ${opt.swatchClass}" aria-hidden="true"></span>
                        <span class="context-menu-label">${esc(opt.label)}</span>
                    </button>
                `;
            }).join("");
        } else {
            return;
        }

        els.sidebarSubmenu.hidden = false;
        const parentRect = triggerBtn.getBoundingClientRect();
        const subRect = els.sidebarSubmenu.getBoundingClientRect();
        const subW = subRect.width || 176;
        const vw = window.innerWidth || 800;
        const nextX = parentRect.right + 4 + subW <= vw - 8
            ? parentRect.right + 4
            : Math.max(8, parentRect.left - subW - 4);
        positionFloatingMenu(els.sidebarSubmenu, { x: nextX, y: parentRect.top - 6 });

        if (focusFirst) {
            const checkedItem = els.sidebarSubmenu.querySelector('[aria-checked="true"]:not(:disabled)');
            const firstItem = els.sidebarSubmenu.querySelector(".context-menu-item:not(:disabled)");
            (checkedItem || firstItem)?.focus({ preventScroll: true });
        }
    }

    function openSidebarContextMenu({
        kind,
        id,
        pageType = "document",
        title = "",
        source = "pages",
        anchorPoint = null,
        anchorEl = null,
        triggerEl = null,
        focusFirst = false,
    }) {
        if (!els.sidebarContextMenu || !state.overview || !id) return;
        closeSidebarContextMenu();
        cancelInlineRename({ restoreFocus: false });

        state.contextMenu = { kind, id, pageType, title, source, triggerEl };
        if (anchorEl && anchorEl.classList.contains("nav-row-more-btn")) {
            anchorEl.setAttribute("aria-expanded", "true");
        }
        const rowEl = triggerEl?.closest?.(".nav-tree-row, .nav-section-row");
        if (rowEl) {
            rowEl.classList.add("has-open-menu");
        }

        if (kind === "section") {
            els.sidebarContextMenu.innerHTML = [
                `<button type="button" class="context-menu-item" role="menuitem" data-menu-action="rename"><span class="context-menu-icon" aria-hidden="true">${svgIcons.pencil}</span><span class="context-menu-label">Rename</span></button>`,
                `<button type="button" class="context-menu-item" role="menuitem" data-menu-action="add-page"><span class="context-menu-icon" aria-hidden="true">${svgIcons.plus}</span><span class="context-menu-label">Add page</span></button>`,
                `<button type="button" class="context-menu-item" role="menuitem" aria-haspopup="menu" aria-expanded="false" data-menu-submenu="status"><span class="context-menu-icon" aria-hidden="true">${svgIcons.circleDashed}</span><span class="context-menu-label">Status</span><span class="context-menu-chevron" aria-hidden="true">${svgIcons.chevronRight}</span></button>`,
                `<button type="button" class="context-menu-item" role="menuitem" aria-haspopup="menu" aria-expanded="false" data-menu-submenu="color"><span class="context-menu-icon" aria-hidden="true">${svgIcons.palette}</span><span class="context-menu-label">Color</span><span class="context-menu-chevron" aria-hidden="true">${svgIcons.chevronRight}</span></button>`,
                '<div class="context-menu-separator" role="separator"></div>',
                `<button type="button" class="context-menu-item" role="menuitem" data-menu-action="copy-link"><span class="context-menu-icon" aria-hidden="true">${svgIcons.link}</span><span class="context-menu-label">Copy link</span></button>`,
                `<button type="button" class="context-menu-item" role="menuitem" data-menu-action="open-browser"><span class="context-menu-icon" aria-hidden="true">${svgIcons.external}</span><span class="context-menu-label">Open in browser</span></button>`,
                '<div class="context-menu-separator" role="separator"></div>',
                `<button type="button" class="context-menu-item is-danger" role="menuitem" aria-haspopup="dialog" data-menu-action="delete-section"><span class="context-menu-icon" aria-hidden="true">${svgIcons.trash}</span><span class="context-menu-label">Delete section…</span></button>`,
            ].join("");
        } else {
            const starsUnavailable = state.overview.starred_document_ids === null;
            const isStarred = !starsUnavailable && getStarredDocumentIds(state.overview).includes(id);
            const starLabel = isStarred ? "Remove from Starred" : "Star";
            const starIcon = isStarred ? svgIcons.starFill : svgIcons.starOutline;
            const isOverviewDoc = kind === "overview" || (state.overview.noodle?.overview_document_id && id === state.overview.noodle.overview_document_id);
            els.sidebarContextMenu.innerHTML = [
                `<button type="button" class="context-menu-item" role="menuitem" data-menu-action="toggle-star"${starsUnavailable ? " disabled" : ""}><span class="context-menu-icon" aria-hidden="true">${starIcon}</span><span class="context-menu-label">${esc(starLabel)}</span></button>`,
                `<button type="button" class="context-menu-item" role="menuitem" data-menu-action="rename"><span class="context-menu-icon" aria-hidden="true">${svgIcons.pencil}</span><span class="context-menu-label">Rename</span></button>`,
                !isOverviewDoc
                    ? `<button type="button" class="context-menu-item" role="menuitem" data-menu-action="add-subpage"><span class="context-menu-icon" aria-hidden="true">${svgIcons.plus}</span><span class="context-menu-label">Add subpage</span></button>`
                    : "",
                '<div class="context-menu-separator" role="separator"></div>',
                `<button type="button" class="context-menu-item" role="menuitem" data-menu-action="copy-link"><span class="context-menu-icon" aria-hidden="true">${svgIcons.link}</span><span class="context-menu-label">Copy link</span></button>`,
                `<button type="button" class="context-menu-item" role="menuitem" data-menu-action="open-browser"><span class="context-menu-icon" aria-hidden="true">${svgIcons.external}</span><span class="context-menu-label">Open in browser</span></button>`,
            ].join("");
        }

        els.sidebarContextMenu.hidden = false;
        if (anchorPoint) {
            positionFloatingMenu(els.sidebarContextMenu, anchorPoint);
        } else if (anchorEl) {
            const rect = anchorEl.getBoundingClientRect();
            positionFloatingMenu(els.sidebarContextMenu, { x: rect.left, y: rect.bottom + 4 });
        } else {
            positionFloatingMenu(els.sidebarContextMenu, { x: 24, y: 80 });
        }

        if (focusFirst) {
            els.sidebarContextMenu.querySelector(".context-menu-item:not(:disabled)")?.focus({ preventScroll: true });
        }
    }

    function startInlineRename({ kind, id, title, source = "pages" }) {
        if (!state.overview || !id) return;
        closeSidebarContextMenu();
        state.renamingRow = {
            kind,
            id,
            initialTitle: title || "",
            draftTitle: title || "",
            source,
            saving: false,
            cancelled: false,
        };
        buildSidebar({ force: true });
        const inputEl = document.getElementById("sidebar-inline-rename-input");
        if (inputEl) {
            inputEl.focus({ preventScroll: true });
            inputEl.select?.();
        }
    }

    function escapeAttrSelectorValue(raw) {
        const str = String(raw ?? "");
        return typeof globalThis.CSS?.escape === "function"
            ? globalThis.CSS.escape(str)
            : str.replace(/["\\]/g, "\\$&");
    }

    function cancelInlineRename({ restoreFocus = true } = {}) {
        if (!state.renamingRow || state.renamingRow.saving) return;
        const prev = state.renamingRow;
        prev.cancelled = true;
        state.renamingRow = null;
        buildSidebar({ force: true });
        if (restoreFocus && els.sidebarNav) {
            const safeId = escapeAttrSelectorValue(prev.id);
            const selector = prev.source === "starred"
                ? `[data-starred-item][data-select-id="${safeId}"]`
                : `[data-select-id="${safeId}"]:not([data-starred-item])`;
            els.sidebarNav.querySelector(selector)?.focus({ preventScroll: true });
        }
    }

    async function commitInlineRename() {
        const renameSession = state.renamingRow;
        if (!renameSession || renameSession.saving || renameSession.cancelled || !state.overview) return;
        const inputEl = document.getElementById("sidebar-inline-rename-input");
        const nextTitle = String(inputEl?.value ?? renameSession.draftTitle ?? "").replace(/[\r\n]+/g, " ").trim();
        if (!nextTitle || nextTitle === renameSession.initialTitle.trim()) {
            cancelInlineRename({ restoreFocus: true });
            return;
        }
        const originScope = getNoodleStorageScope(state.overview);
        const expectedTargetUrl = state.overview?.targetUrl || null;
        const opToken = Symbol("rename");
        renameSession.saving = true;
        activeSidebarMutations.add(opToken);
        interruptInFlightOverviewRefresh();
        if (inputEl) inputEl.disabled = true;
        setSyncState("syncing", "Saving");
        let succeeded = false;
        try {
            const res = await apiFetch("/api/doc-metadata", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    id: renameSession.id,
                    title: nextTitle,
                    ...(expectedTargetUrl ? { expectedTargetUrl } : {}),
                }),
            });
            if (!state.overview || getNoodleStorageScope(state.overview) !== originScope) {
                return;
            }
            const updatedTitle = res?.document?.title || res?.doc?.title || nextTitle;
            state.renamingRow = null;
            applyUpdatedTitleInSidebar(renameSession.id, updatedTitle);
            if (state.doc && state.doc.id === renameSession.id) {
                state.doc.title = updatedTitle;
                if (state.doc.raw) state.doc.raw.title = updatedTitle;
                if (!state.isEditing) {
                    if (els.pageHeaderTitle) els.pageHeaderTitle.textContent = updatedTitle;
                    const docTitleEl = els.contentContainer?.querySelector(".doc-title");
                    if (docTitleEl) docTitleEl.textContent = updatedTitle;
                }
            } else if (state.htmlDoc && state.htmlDoc.id === renameSession.id) {
                state.htmlDoc.title = updatedTitle;
                if (els.pageHeaderTitle) els.pageHeaderTitle.textContent = updatedTitle;
            } else if (state.selected?.id === renameSession.id && els.pageHeaderTitle) {
                els.pageHeaderTitle.textContent = updatedTitle;
            }
            buildSidebar({ force: true });
            const safeRenameId = escapeAttrSelectorValue(renameSession.id);
            const focusSelector = renameSession.source === "starred"
                ? `[data-starred-item][data-select-id="${safeRenameId}"]`
                : `[data-select-id="${safeRenameId}"]:not([data-starred-item])`;
            els.sidebarNav?.querySelector(focusSelector)?.focus({ preventScroll: true });
            setSyncState("", "Live");
            succeeded = true;
        } catch (error) {
            if (state.renamingRow === renameSession) {
                state.renamingRow = null;
            }
            if (state.overview && getNoodleStorageScope(state.overview) === originScope) {
                buildSidebar({ force: true });
                surfaceActionError("Could not rename item", error);
            }
        } finally {
            activeSidebarMutations.delete(opToken);
            if (!isMutatingSidebar() && state.pendingRefreshAfterSave && succeeded) {
                state.pendingRefreshAfterSave = false;
                refreshAll({ preserveScroll: true });
            }
        }
    }

    async function handleUpdateSectionField(sectionId, patch) {
        if (!state.overview || !sectionId || isMutatingSidebar()) return;
        const originScope = getNoodleStorageScope(state.overview);
        const expectedTargetUrl = state.overview?.targetUrl || null;
        const opToken = Symbol("updateSection");
        activeSidebarMutations.add(opToken);
        interruptInFlightOverviewRefresh();
        setSyncState("syncing", "Saving");
        let succeeded = false;
        try {
            const response = await apiFetch(`/api/sections/${encodeURIComponent(sectionId)}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    ...patch,
                    ...(expectedTargetUrl ? { expectedTargetUrl } : {}),
                }),
            });
            if (!state.overview || getNoodleStorageScope(state.overview) !== originScope) {
                return;
            }
            const updatedSection = response?.section || response?.document || {};
            const targetRow = (state.overview.docs || []).find((d) => d?.id === sectionId);
            if (targetRow) {
                if (Object.hasOwn(patch, "status")) {
                    targetRow.status = Object.hasOwn(updatedSection, "status") ? updatedSection.status : patch.status;
                }
                if (Object.hasOwn(patch, "color")) {
                    targetRow.color = Object.hasOwn(updatedSection, "color") ? updatedSection.color : patch.color;
                }
            }
            buildSidebar({ force: true });
            if (state.selected?.kind === "section" && state.selected?.id === sectionId && !state.isEditing) {
                state.loadedContentKey = null;
                await loadSelectedContent({ preserveScroll: true, gen: state.contentGen });
            }
            setSyncState("", "Live");
            succeeded = true;
        } catch (error) {
            if (state.overview && getNoodleStorageScope(state.overview) === originScope) {
                surfaceActionError("Could not update section", error);
            }
        } finally {
            activeSidebarMutations.delete(opToken);
            if (!isMutatingSidebar() && state.pendingRefreshAfterSave && succeeded) {
                state.pendingRefreshAfterSave = false;
                refreshAll({ preserveScroll: true });
            }
        }
    }

    function setModalBackgroundInert(inert) {
        if (els.sidebar) {
            els.sidebar.inert = Boolean(inert) || els.sidebar.classList.contains("collapsed");
        }
        if (els.mainPane) {
            els.mainPane.inert = Boolean(inert);
        }
    }

    function closeSectionDeleteDialog({ restoreFocus = false } = {}) {
        const prev = state.deleteSectionDialog;
        state.deleteSectionDialog = null;
        setModalBackgroundInert(false);
        if (els.sectionDeleteBackdrop) {
            els.sectionDeleteBackdrop.hidden = true;
            els.sectionDeleteBackdrop.innerHTML = "";
        }
        if (restoreFocus && prev?.triggerEl?.isConnected && typeof prev.triggerEl.focus === "function") {
            prev.triggerEl.focus({ preventScroll: true });
        }
    }

    function openSectionDeleteDialog(sectionId, sectionTitle, triggerEl = null) {
        if (!els.sectionDeleteBackdrop || !state.overview || !sectionId) return;
        const docs = Array.isArray(state.overview.docs) ? state.overview.docs : [];
        const descendantIds = collectSectionDescendantPageIds(docs, sectionId);
        const hasChildren = descendantIds.length > 0;
        state.deleteSectionDialog = {
            sectionId,
            sectionTitle: sectionTitle || "Untitled section",
            descendantIds,
            triggerEl,
            deleting: false,
            error: null,
        };
        const countPhrase = descendantIds.length === 1 ? "1 page" : `${descendantIds.length} pages`;
        const descText = hasChildren
            ? `This section contains ${countPhrase}. Choose whether to keep its pages at the top level of this Noodle or permanently delete them.`
            : "This empty section will be permanently deleted.";
        const actionsHtml = hasChildren
            ? `
                <button type="button" class="btn" id="section-delete-cancel-btn">Cancel</button>
                <button type="button" class="btn" data-delete-section-confirm="promote">Keep pages</button>
                <button type="button" class="btn btn-danger" data-delete-section-confirm="delete">Delete section and pages</button>
            `
            : `
                <button type="button" class="btn" id="section-delete-cancel-btn">Cancel</button>
                <button type="button" class="btn btn-danger" data-delete-section-confirm="promote">Delete section</button>
            `;

        els.sectionDeleteBackdrop.innerHTML = `
            <div class="modal-dialog" id="section-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="section-delete-title" aria-describedby="section-delete-desc">
                <h2 class="modal-title" id="section-delete-title">Delete "${esc(state.deleteSectionDialog.sectionTitle)}"?</h2>
                <p class="modal-description" id="section-delete-desc">${esc(descText)}</p>
                <div id="section-delete-error-slot"></div>
                <div class="modal-actions">
                    ${actionsHtml}
                </div>
            </div>
        `;
        setModalBackgroundInert(true);
        els.sectionDeleteBackdrop.hidden = false;
        els.sectionDeleteBackdrop.querySelector("#section-delete-cancel-btn")?.focus({ preventScroll: true });
    }

    async function confirmDeleteSection(strategy) {
        const dialogState = state.deleteSectionDialog;
        if (!dialogState || dialogState.deleting || !state.overview) return;
        if (strategy !== "promote" && strategy !== "delete") return;
        const originScope = getNoodleStorageScope(state.overview);
        const expectedTargetUrl = state.overview?.targetUrl || "";
        const opToken = Symbol("deleteSection");
        dialogState.deleting = true;
        activeSidebarMutations.add(opToken);
        interruptInFlightOverviewRefresh();
        for (const btn of els.sectionDeleteBackdrop?.querySelectorAll("button") || []) {
            btn.disabled = true;
        }
        setSyncState("syncing", "Saving");
        let nextRefreshOptions = null;
        try {
            const params = new URLSearchParams({
                descendants: strategy,
                ...(expectedTargetUrl ? { expectedTargetUrl } : {}),
            });
            await apiFetch(`/api/sections/${encodeURIComponent(dialogState.sectionId)}?${params.toString()}`, {
                method: "DELETE",
            });
            if (!state.overview || getNoodleStorageScope(state.overview) !== originScope) {
                if (state.deleteSectionDialog === dialogState) {
                    closeSectionDeleteDialog();
                }
                return;
            }
            const deletedDescendantSet = new Set(dialogState.descendantIds);
            state.collapsedSectionIds.delete(dialogState.sectionId);
            persistCollapsedSections();
            state.unsavedDrafts.delete(dialogState.sectionId);
            if (strategy === "delete") {
                for (const childId of deletedDescendantSet) {
                    state.expandedDocIds.delete(childId);
                    state.collapsedDocIds.delete(childId);
                    state.unsavedDrafts.delete(childId);
                }
                persistDocExpansion();
            }
            const wasSelectedSection = state.selected?.kind === "section" && state.selected?.id === dialogState.sectionId;
            const wasDeletedDescendant = strategy === "delete" &&
                state.selected?.kind === "doc" &&
                deletedDescendantSet.has(state.selected.id);
            if (state.deleteSectionDialog === dialogState) {
                closeSectionDeleteDialog();
            }

            if (wasSelectedSection || wasDeletedDescendant) {
                hideSelectionPill();
                state.isEditing = false;
                state.editSession = null;
                state.savedLinkRange = null;
                state.doc = null;
                state.htmlDoc = null;
                state.contentCommitted = false;
                state.loadedContentKey = null;
                state.selected = {
                    kind: "overview",
                    id: state.overview?.noodle?.overview_document_id || null,
                    pageType: "document",
                    title: state.overview?.noodle?.title || "",
                };
                state.pendingSelectionSync = true;
                nextRefreshOptions = { preserveScroll: false, announceSelection: true };
            } else {
                nextRefreshOptions = { preserveScroll: true };
            }
        } catch (error) {
            dialogState.deleting = false;
            if (state.deleteSectionDialog === dialogState) {
                for (const btn of els.sectionDeleteBackdrop?.querySelectorAll("button") || []) {
                    btn.disabled = false;
                }
                els.sectionDeleteBackdrop?.querySelector("#section-delete-cancel-btn")?.focus({ preventScroll: true });
                setSyncState("error", error?.status === 409 ? "Conflict" : "Error");
                const errSlot = document.getElementById("section-delete-error-slot");
                if (errSlot) {
                    errSlot.innerHTML = `<div class="error-banner" role="alert">${esc(error?.message || "Could not delete section.")}</div>`;
                }
            }
        } finally {
            activeSidebarMutations.delete(opToken);
        }
        if (nextRefreshOptions) {
            await refreshAll(nextRefreshOptions);
        }
    }

    if (els.sidebarCollapseBtn) {
        els.sidebarCollapseBtn.addEventListener("click", () => {
            state.userToggledSidebar = true;
            if (els.sidebar.classList.contains("compact-rail")) {
                applySidebarWidth(defaultSidebarWidth, true);
                setSidebarCollapsed(false);
            } else {
                setSidebarCollapsed(true);
            }
        });
    }

    if (els.sidebarExpandBtn) {
        els.sidebarExpandBtn.addEventListener("click", () => {
            state.userToggledSidebar = true;
            if (els.sidebar.classList.contains("compact-rail")) {
                applySidebarWidth(defaultSidebarWidth, true);
            }
            setSidebarCollapsed(false);
        });
    }

    if (els.sidebarResizer) {
        let dragging = false;

        els.sidebarResizer.addEventListener("pointerdown", (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            dragging = true;
            els.sidebarResizer.classList.add("dragging");
            els.appShell.classList.add("is-resizing");
            if (typeof els.sidebarResizer.setPointerCapture === "function") {
                try {
                    els.sidebarResizer.setPointerCapture(event.pointerId);
                } catch {
                    // ignore pointer capture failures
                }
            }
        });

        window.addEventListener("pointermove", (event) => {
            if (!dragging) return;
            applySidebarWidth(event.clientX, false);
        });

        const finishResize = (event) => {
            if (!dragging) return;
            dragging = false;
            els.sidebarResizer.classList.remove("dragging");
            els.appShell.classList.remove("is-resizing");
            applySidebarWidth(event.clientX, true);
        };

        window.addEventListener("pointerup", finishResize);
        window.addEventListener("pointercancel", finishResize);

        els.sidebarResizer.addEventListener("dblclick", () => {
            applySidebarWidth(defaultSidebarWidth, true);
        });

        els.sidebarResizer.addEventListener("keydown", (event) => {
            const isCompact = els.sidebar.classList.contains("compact-rail");
            const currentWidth = els.sidebar.getBoundingClientRect().width || defaultSidebarWidth;
            if (event.key === "ArrowLeft") {
                event.preventDefault();
                applySidebarWidth(currentWidth - 16, true);
            } else if (event.key === "ArrowRight") {
                event.preventDefault();
                applySidebarWidth(isCompact ? minSidebarWidth : currentWidth + 16, true);
            }
        });
    }

    els.sidebarNav.addEventListener("click", (event) => {
        if (event.target.closest("#sidebar-inline-rename-input")) {
            return;
        }

        const moreBtn = event.target.closest("[data-row-menu-kind]");
        if (moreBtn) {
            event.preventDefault();
            event.stopPropagation();
            const rowKind = moreBtn.getAttribute("data-row-menu-kind");
            const rowId = moreBtn.getAttribute("data-row-menu-id");
            if (
                state.contextMenu &&
                !els.sidebarContextMenu?.hidden &&
                state.contextMenu.triggerEl === moreBtn
            ) {
                closeSidebarContextMenu({ restoreFocus: true });
                return;
            }
            openSidebarContextMenu({
                kind: rowKind,
                id: rowId,
                pageType: moreBtn.getAttribute("data-row-menu-type") || (rowKind === "section" ? "section" : "document"),
                title: moreBtn.getAttribute("data-row-menu-title") || "",
                source: "pages",
                anchorEl: moreBtn,
                triggerEl: moreBtn,
                focusFirst: true,
            });
            return;
        }

        const createRootBtn = event.target.closest("[data-create-doc-root]");
        if (createRootBtn) {
            event.preventDefault();
            closeSidebarContextMenu();
            handleCreateDoc(null);
            return;
        }

        const createChildBtn = event.target.closest("[data-create-doc-parent]");
        if (createChildBtn) {
            event.preventDefault();
            closeSidebarContextMenu();
            const parentId = createChildBtn.getAttribute("data-create-doc-parent") || null;
            handleCreateDoc(parentId);
            return;
        }

        const sectionToggle = event.target.closest("[data-toggle-section-id]");
        if (sectionToggle) {
            closeSidebarContextMenu();
            const sectionId = sectionToggle.getAttribute("data-toggle-section-id");
            if (sectionId) {
                if (state.collapsedSectionIds.has(sectionId)) {
                    state.collapsedSectionIds.delete(sectionId);
                } else {
                    state.collapsedSectionIds.add(sectionId);
                }
                persistCollapsedSections();
                buildSidebar();
            }
            return;
        }

        const docToggle = event.target.closest("[data-toggle-doc-children]");
        if (docToggle) {
            closeSidebarContextMenu();
            const docId = docToggle.getAttribute("data-toggle-doc-children");
            if (docId) {
                const currentlyExpanded = docToggle.getAttribute("aria-expanded") === "true";
                if (currentlyExpanded) {
                    state.expandedDocIds.delete(docId);
                    state.collapsedDocIds.add(docId);
                } else {
                    state.collapsedDocIds.delete(docId);
                    state.expandedDocIds.add(docId);
                }
                persistDocExpansion();
                buildSidebar();
            }
            return;
        }

        const button = event.target.closest("[data-select-kind]");
        if (!button) return;
        closeSidebarContextMenu();
        const kind = button.getAttribute("data-select-kind");
        const id = button.getAttribute("data-select-id") || null;
        const pageType = button.getAttribute("data-select-type") || (kind === "section" ? "section" : "document");
        const title = button.getAttribute("data-select-title") || "";
        const source = button.hasAttribute("data-starred-item")
            ? "starred"
            : button.closest("#sidebar-pages-group")
                ? "pages"
                : undefined;
        handleSelectItem({ kind, id, pageType, title, source });
    });

    els.sidebarNav.addEventListener("contextmenu", (event) => {
        if (els.sidebar.classList.contains("compact-rail")) return;
        const starredBtn = event.target.closest("[data-starred-item]");
        if (starredBtn) {
            const id = starredBtn.getAttribute("data-select-id") || "";
            if (!id) return;
            event.preventDefault();
            openSidebarContextMenu({
                kind: starredBtn.getAttribute("data-select-kind") || "doc",
                id,
                pageType: starredBtn.getAttribute("data-select-type") || "document",
                title: starredBtn.getAttribute("data-select-title") || "",
                source: "starred",
                anchorPoint: { x: event.clientX, y: event.clientY },
                triggerEl: starredBtn,
                focusFirst: true,
            });
            return;
        }
        const pageRow = event.target.closest(".nav-tree-row[data-page-row-id]");
        if (pageRow && !pageRow.classList.contains("is-renaming")) {
            const id = pageRow.getAttribute("data-page-row-id") || "";
            const itemBtn = pageRow.querySelector("[data-select-kind]");
            if (!id) return;
            event.preventDefault();
            openSidebarContextMenu({
                kind: "doc",
                id,
                pageType: itemBtn?.getAttribute("data-select-type") || "document",
                title: itemBtn?.getAttribute("data-select-title") || "",
                source: "pages",
                anchorPoint: { x: event.clientX, y: event.clientY },
                triggerEl: itemBtn || pageRow,
                focusFirst: true,
            });
            return;
        }
        const sectionRow = event.target.closest(".nav-section-row[data-section-row-id]");
        if (sectionRow && !sectionRow.classList.contains("is-renaming")) {
            const id = sectionRow.getAttribute("data-section-row-id") || "";
            const headerBtn = sectionRow.querySelector("[data-select-kind]");
            if (!id) return;
            event.preventDefault();
            openSidebarContextMenu({
                kind: "section",
                id,
                pageType: "section",
                title: headerBtn?.getAttribute("data-select-title") || "",
                source: "pages",
                anchorPoint: { x: event.clientX, y: event.clientY },
                triggerEl: headerBtn || sectionRow,
                focusFirst: true,
            });
        }
    });

    els.sidebarNav.addEventListener("input", (event) => {
        if (event.target?.id === "sidebar-inline-rename-input" && state.renamingRow) {
            state.renamingRow.draftTitle = event.target.value;
        }
    });

    els.sidebarNav.addEventListener("keydown", (event) => {
        if (event.target?.id === "sidebar-inline-rename-input" && state.renamingRow) {
            if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                commitInlineRename();
            } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                cancelInlineRename({ restoreFocus: true });
            }
        }
    });

    els.sidebarNav.addEventListener("focusout", (event) => {
        if (event.target?.id === "sidebar-inline-rename-input" && state.renamingRow && !state.renamingRow.saving && !state.renamingRow.cancelled) {
            cancelInlineRename({ restoreFocus: false });
        }
    });

    els.sidebarNav.addEventListener("scroll", () => {
        if (state.contextMenu) {
            closeSidebarContextMenu();
        }
    }, { passive: true });

    if (els.sidebarContextMenu) {
        els.sidebarContextMenu.addEventListener("pointerover", (event) => {
            const submenuTrigger = event.target.closest("[data-menu-submenu]");
            if (submenuTrigger) {
                const subKind = submenuTrigger.getAttribute("data-menu-submenu");
                if (els.sidebarSubmenu?.hidden || els.sidebarSubmenu?.getAttribute("data-submenu-kind") !== subKind) {
                    openSidebarSubmenu(subKind, submenuTrigger, { focusFirst: false });
                }
                return;
            }
            const regularItem = event.target.closest("[data-menu-action]");
            if (regularItem) {
                closeSidebarSubmenu();
            }
        });

        els.sidebarContextMenu.addEventListener("click", async (event) => {
            const submenuTrigger = event.target.closest("[data-menu-submenu]");
            if (submenuTrigger) {
                event.preventDefault();
                event.stopPropagation();
                openSidebarSubmenu(submenuTrigger.getAttribute("data-menu-submenu"), submenuTrigger, { focusFirst: true });
                return;
            }
            const actionBtn = event.target.closest("[data-menu-action]");
            if (!actionBtn || actionBtn.disabled || !state.contextMenu) return;
            event.preventDefault();
            event.stopPropagation();
            const ctx = { ...state.contextMenu };
            const action = actionBtn.getAttribute("data-menu-action");
            closeSidebarContextMenu();

            if (action === "toggle-star") {
                await handleToggleStar(ctx.id);
            } else if (action === "rename") {
                startInlineRename(ctx);
            } else if (action === "add-subpage" || action === "add-page") {
                await handleCreateDoc(ctx.id);
            } else if (action === "copy-link") {
                const linkUrl = resolveSidebarItemWebUrl(ctx.kind, ctx.id);
                await writeTextToClipboard(linkUrl);
            } else if (action === "open-browser") {
                const linkUrl = resolveSidebarItemWebUrl(ctx.kind, ctx.id);
                window.open(linkUrl, "_blank", "noopener,noreferrer");
            } else if (action === "delete-section") {
                openSectionDeleteDialog(ctx.id, ctx.title, ctx.triggerEl);
            }
        });

        els.sidebarContextMenu.addEventListener("keydown", (event) => {
            const items = Array.from(els.sidebarContextMenu.querySelectorAll(".context-menu-item:not(:disabled)"));
            if (items.length === 0) return;
            const activeItem = event.target.closest(".context-menu-item");
            const currIdx = items.indexOf(activeItem);
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeSidebarContextMenu({ restoreFocus: true });
                return;
            }
            if (event.key === "ArrowRight" && activeItem?.hasAttribute("data-menu-submenu")) {
                event.preventDefault();
                event.stopPropagation();
                openSidebarSubmenu(activeItem.getAttribute("data-menu-submenu"), activeItem, { focusFirst: true });
                return;
            }
            if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                event.stopPropagation();
                let nextIdx = 0;
                if (event.key === "Home") nextIdx = 0;
                else if (event.key === "End") nextIdx = items.length - 1;
                else if (event.key === "ArrowDown") nextIdx = currIdx === -1 ? 0 : (currIdx + 1) % items.length;
                else nextIdx = currIdx <= 0 ? items.length - 1 : currIdx - 1;
                items[nextIdx]?.focus({ preventScroll: true });
            }
        });
    }

    if (els.sidebarSubmenu) {
        els.sidebarSubmenu.addEventListener("click", async (event) => {
            const statusBtn = event.target.closest("[data-section-status]");
            if (statusBtn && state.contextMenu) {
                event.preventDefault();
                event.stopPropagation();
                const sectionId = state.contextMenu.id;
                const rawVal = statusBtn.getAttribute("data-section-status") || "";
                const nextStatus = rawVal || null;
                closeSidebarContextMenu({ restoreFocus: true });
                await handleUpdateSectionField(sectionId, { status: nextStatus });
                return;
            }
            const colorBtn = event.target.closest("[data-section-color]");
            if (colorBtn && state.contextMenu) {
                event.preventDefault();
                event.stopPropagation();
                const sectionId = state.contextMenu.id;
                const rawVal = colorBtn.getAttribute("data-section-color") || "";
                const nextColor = rawVal || null;
                closeSidebarContextMenu({ restoreFocus: true });
                await handleUpdateSectionField(sectionId, { color: nextColor });
            }
        });

        els.sidebarSubmenu.addEventListener("keydown", (event) => {
            const items = Array.from(els.sidebarSubmenu.querySelectorAll(".context-menu-item:not(:disabled)"));
            const activeItem = event.target.closest(".context-menu-item");
            const currIdx = items.indexOf(activeItem);
            if (event.key === "Escape" || event.key === "ArrowLeft") {
                event.preventDefault();
                event.stopPropagation();
                const subKind = els.sidebarSubmenu.getAttribute("data-submenu-kind");
                closeSidebarSubmenu();
                els.sidebarContextMenu?.querySelector(`[data-menu-submenu="${subKind}"]`)?.focus({ preventScroll: true });
                return;
            }
            if (items.length > 0 && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                event.stopPropagation();
                let nextIdx = 0;
                if (event.key === "Home") nextIdx = 0;
                else if (event.key === "End") nextIdx = items.length - 1;
                else if (event.key === "ArrowDown") nextIdx = currIdx === -1 ? 0 : (currIdx + 1) % items.length;
                else nextIdx = currIdx <= 0 ? items.length - 1 : currIdx - 1;
                items[nextIdx]?.focus({ preventScroll: true });
            }
        });
    }

    if (els.sectionDeleteBackdrop) {
        els.sectionDeleteBackdrop.addEventListener("click", (event) => {
            if (event.target === els.sectionDeleteBackdrop && !state.deleteSectionDialog?.deleting) {
                closeSectionDeleteDialog({ restoreFocus: true });
                return;
            }
            if (event.target.closest("#section-delete-cancel-btn") && !state.deleteSectionDialog?.deleting) {
                event.preventDefault();
                closeSectionDeleteDialog({ restoreFocus: true });
                return;
            }
            const confirmBtn = event.target.closest("[data-delete-section-confirm]");
            if (confirmBtn) {
                event.preventDefault();
                confirmDeleteSection(confirmBtn.getAttribute("data-delete-section-confirm"));
            }
        });

        els.sectionDeleteBackdrop.addEventListener("keydown", (event) => {
            if (event.key !== "Tab" || els.sectionDeleteBackdrop.hidden) return;
            const focusable = Array.from(
                els.sectionDeleteBackdrop.querySelectorAll("button:not(:disabled), [tabindex]:not([tabindex='-1']):not(:disabled)"),
            );
            if (focusable.length === 0) {
                event.preventDefault();
                return;
            }
            const currIdx = focusable.indexOf(document.activeElement);
            event.preventDefault();
            event.stopPropagation();
            if (event.shiftKey) {
                const prevIdx = currIdx <= 0 ? focusable.length - 1 : currIdx - 1;
                focusable[prevIdx]?.focus({ preventScroll: true });
            } else {
                const nextIdx = currIdx === -1 || currIdx >= focusable.length - 1 ? 0 : currIdx + 1;
                focusable[nextIdx]?.focus({ preventScroll: true });
            }
        });
    }

    if (els.starPageBtn) {
        els.starPageBtn.addEventListener("click", () => {
            handleToggleStar();
        });
    }

    async function handleAttachSelectionToChat() {
        const resolved = resolveActiveReadableSelection();
        const passage = state.pendingPassage || resolved?.passage;
        const liveRange = (state.pendingSelectionRange || resolved?.range)?.cloneRange?.() ?? null;
        if (!passage || passage.exceedsLimit || !state.selected || !state.activeTargetUrl) return;
        const originEpoch = targetEpoch;
        state.selected = {
            ...state.selected,
            selectedPassage: {
                quote: passage.quote,
                prefix: passage.prefix,
                suffix: passage.suffix,
            },
        };
        hideSelectionPill();
        if (liveRange) {
            syncPersistentPassageHighlight(liveRange);
        }
        if (typeof window.getSelection === "function") {
            window.getSelection()?.removeAllRanges();
        }
        setSyncState("syncing", "Saving");
        try {
            await notifySelection(state.selected, { pushAttachment: true });
            if (originEpoch !== targetEpoch) return;
            setSyncState("", "Live");
        } catch {
            if (originEpoch !== targetEpoch) return;
            syncPersistentPassageHighlight();
            setSyncState("error", "Error");
        }
    }

    async function handleClearAttachedSelection() {
        const confirmedBase = state.confirmedSelection || state.selected;
        if (!state.confirmedPassage || !state.activeTargetUrl || !confirmedBase) return;
        const originEpoch = targetEpoch;
        const { selectedPassage: _ignored, ...cleanBase } = confirmedBase;
        if (
            state.selected &&
            state.selected.kind === cleanBase.kind &&
            (state.selected.id || null) === (cleanBase.id || null)
        ) {
            const { selectedPassage: _removed, ...restSelected } = state.selected;
            state.selected = restSelected;
        }
        if (els.clearSelectionChipBtn) els.clearSelectionChipBtn.disabled = true;
        setSyncState("syncing", "Saving");
        try {
            await notifySelection(cleanBase);
            if (originEpoch !== targetEpoch) return;
            setSyncState("", "Live");
        } catch {
            if (originEpoch !== targetEpoch) return;
            setSyncState("error", "Error");
        } finally {
            if (els.clearSelectionChipBtn) els.clearSelectionChipBtn.disabled = false;
        }
    }

    async function writeTextToClipboard(text) {
        if (navigator?.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch {
                // Fall back to execCommand("copy") when Clipboard API permission is denied in webviews.
            }
        }
        if (typeof document.execCommand === "function" && document.body) {
            const prevActive = document.activeElement;
            const sel = typeof window.getSelection === "function" ? window.getSelection() : null;
            const savedRanges = [];
            if (sel) {
                for (let i = 0; i < sel.rangeCount; i++) {
                    savedRanges.push(sel.getRangeAt(i).cloneRange());
                }
            }
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.setAttribute("readonly", "");
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            ta.style.pointerEvents = "none";
            document.body.appendChild(ta);
            try {
                ta.select();
                return Boolean(document.execCommand("copy"));
            } finally {
                ta.remove();
                if (sel && savedRanges.length > 0) {
                    try {
                        sel.removeAllRanges();
                        for (const r of savedRanges) {
                            sel.addRange(r);
                        }
                    } catch {
                        // ignore selection restoration errors
                    }
                }
                if (prevActive && typeof prevActive.focus === "function" && prevActive.isConnected) {
                    try {
                        prevActive.focus({ preventScroll: true });
                    } catch {
                        // ignore focus restoration errors
                    }
                }
            }
        }
        return false;
    }

    async function handleCopyQuoteFromSelection() {
        const passage = state.pendingPassage || resolveActiveReadableSelection()?.passage;
        if (!passage) return;
        const formatted = formatMarkdownBlockquote(passage.fullQuote ?? passage.quote);
        if (!formatted) return;
        try {
            const copied = await writeTextToClipboard(formatted);
            if (!copied) return;
            if (els.selectionCopyQuoteBtn) {
                els.selectionCopyQuoteBtn.classList.add("is-copied");
                els.selectionCopyQuoteBtn.innerHTML = svgIcons.check;
                els.selectionCopyQuoteBtn.setAttribute("title", "Copied Markdown quote");
                els.selectionCopyQuoteBtn.setAttribute("aria-label", "Copied Markdown quote");
                if (state.copyFeedbackTimer !== null) {
                    clearTimeout(state.copyFeedbackTimer);
                }
                state.copyFeedbackTimer = setTimeout(() => {
                    state.copyFeedbackTimer = null;
                    if (els.selectionCopyQuoteBtn) {
                        els.selectionCopyQuoteBtn.classList.remove("is-copied");
                        els.selectionCopyQuoteBtn.innerHTML = svgIcons.copy;
                        els.selectionCopyQuoteBtn.setAttribute("title", "Copy Markdown quote");
                        els.selectionCopyQuoteBtn.setAttribute("aria-label", "Copy Markdown quote");
                    }
                }, 1500);
            }
        } catch {
            // ignore clipboard errors in restricted environments
        }
    }

    if (els.selectionHandoffPill) {
        const preserveSelectionOnPress = (event) => {
            // Keep the active DOM text selection alive while clicking pill actions.
            event.preventDefault();
        };
        els.selectionHandoffPill.addEventListener("pointerdown", preserveSelectionOnPress);
        els.selectionHandoffPill.addEventListener("mousedown", preserveSelectionOnPress);
    }

    els.contentContainer.addEventListener("pointerdown", (event) => {
        if (!state.isEditing && event.button === 0 && event.target.closest(".markdown-body")) {
            state.pointerSelecting = true;
        }
    });

    const finishPointerSelection = () => {
        if (!state.pointerSelecting) return;
        state.pointerSelecting = false;
        updateSelectionPillFromDom();
    };
    window.addEventListener("pointerup", finishPointerSelection);
    window.addEventListener("pointercancel", finishPointerSelection);

    document.addEventListener("selectionchange", () => {
        if (state.pointerSelecting) return;
        updateSelectionPillFromDom();
    });

    els.mainPane.addEventListener("scroll", () => {
        if (state.contextMenu) {
            closeSidebarContextMenu();
        }
        if (!state.pendingSelectionRange) return;
        positionSelectionPill(state.pendingSelectionRange);
    }, { passive: true });

    window.addEventListener("resize", () => {
        if (state.contextMenu) {
            closeSidebarContextMenu();
        }
        if (!state.pendingSelectionRange) return;
        positionSelectionPill(state.pendingSelectionRange);
    });

    els.mainPane.addEventListener("click", (event) => {
        if (event.target.closest("#star-page-btn")) {
            return;
        }
        if (event.target.closest("#selection-add-to-chat-btn")) {
            event.preventDefault();
            handleAttachSelectionToChat();
            return;
        }
        if (event.target.closest("#selection-copy-quote-btn")) {
            event.preventDefault();
            handleCopyQuoteFromSelection();
            return;
        }
        if (event.target.closest("#clear-selection-chip-btn")) {
            event.preventDefault();
            handleClearAttachedSelection();
            return;
        }
        const htmlModeBtn = event.target.closest("[data-html-view-mode]");
        if (htmlModeBtn && state.htmlDoc) {
            event.preventDefault();
            const restoreFocus = document.activeElement === htmlModeBtn;
            const nextMode = htmlModeBtn.getAttribute("data-html-view-mode") === "code" ? "code" : "preview";
            if (state.htmlViewMode !== nextMode) {
                state.htmlViewMode = nextMode;
                if (nextMode === "preview") {
                    state.htmlFrameNonce++;
                }
                updatePageHeaderFrame({
                    title: state.htmlDoc.title,
                    kind: state.selected?.kind || "doc",
                    pageType: "html",
                    isEditableMarkdown: false,
                    starrableDocId: state.htmlDoc.id || null,
                });
                els.contentContainer.innerHTML = renderHtmlPageView({
                    html: state.htmlDoc.html,
                    previewUrl: state.htmlDoc.previewUrl,
                    title: state.htmlDoc.title,
                    viewMode: state.htmlViewMode,
                    frameRev: state.htmlFrameNonce,
                });
                if (restoreFocus) {
                    els.pageEditActions?.querySelector(`[data-html-view-mode="${nextMode}"]`)?.focus({ preventScroll: true });
                }
            }
            return;
        }
        const createInPaneBtn = event.target.closest("[data-create-doc-parent]");
        if (createInPaneBtn && !state.isEditing) {
            event.preventDefault();
            const parentId = createInPaneBtn.getAttribute("data-create-doc-parent") || null;
            handleCreateDoc(parentId);
            return;
        }
        const selectCard = event.target.closest("[data-select-kind]");
        if (selectCard && !state.isEditing) {
            const kind = selectCard.getAttribute("data-select-kind");
            const id = selectCard.getAttribute("data-select-id") || null;
            const pageType = selectCard.getAttribute("data-select-type") || (kind === "section" ? "section" : "document");
            const title = selectCard.getAttribute("data-select-title") || "";
            handleSelectItem({ kind, id, pageType, title });
            return;
        }
        const modeRadio = event.target.closest("[data-editor-mode]");
        if (modeRadio) {
            event.preventDefault();
            switchEditorMode(modeRadio.getAttribute("data-editor-mode"));
            return;
        }
        const headingTrigger = event.target.closest("#toolbar-heading-trigger");
        if (headingTrigger) {
            event.preventDefault();
            closeLinkPopover();
            const menu = document.getElementById("toolbar-heading-menu");
            if (menu) {
                const nextOpen = menu.hidden;
                menu.hidden = !nextOpen;
                headingTrigger.setAttribute("aria-expanded", String(nextOpen));
                if (nextOpen) {
                    syncToolbarActiveState();
                }
            }
            return;
        }
        const toolBtn = event.target.closest("[data-wysiwyg-cmd]");
        if (toolBtn) {
            event.preventDefault();
            closeHeadingMenu();
            handleToolbarCommand(toolBtn.getAttribute("data-wysiwyg-cmd"));
            return;
        }
        if (event.target.closest("#wysiwyg-link-apply")) {
            event.preventDefault();
            applyLinkFromToolbar();
            return;
        }
        if (event.target.closest("#wysiwyg-link-cancel")) {
            event.preventDefault();
            closeLinkPopover({ restoreFocus: true });
            return;
        }
        if (
            !state.isEditing &&
            state.doc &&
            state.doc.id &&
            !state.savingTask &&
            !event.target.closest("a, input, button, select, textarea, label")
        ) {
            const titleTarget = event.target.closest(".doc-title");
            const bodyTarget = event.target.closest(".markdown-body");
            const containerTarget = titleTarget || bodyTarget;
            if (containerTarget) {
                const sel = typeof window.getSelection === "function" ? window.getSelection() : null;
                const hasSelectionInsideTarget = Boolean(
                    sel &&
                    !sel.isCollapsed &&
                    sel.toString() &&
                    sel.anchorNode &&
                    containerTarget.contains(sel.anchorNode),
                );
                if (!hasSelectionInsideTarget) {
                    enterEditMode(null, { focusTarget: titleTarget ? "title" : "body" });
                    return;
                }
            }
        }
        if (event.target.closest("#cancel-edit-btn")) {
            cancelEditMode();
            return;
        }
        if (event.target.closest("#save-edit-btn")) {
            saveEditMode();
            return;
        }
        if (event.target.closest("#reload-latest-btn")) {
            if (state.editSession?.docId) {
                state.unsavedDrafts.delete(state.editSession.docId);
            }
            state.isEditing = false;
            state.editSession = null;
            state.savedLinkRange = null;
            state.loadedContentKey = null;
            refreshAll({ preserveScroll: true });
        }
    });

    if (els.editorToolbarHost) {
        els.editorToolbarHost.addEventListener("mousedown", (event) => {
            if (event.target.closest("[data-wysiwyg-cmd], #toolbar-heading-trigger")) {
                event.preventDefault();
            }
        });

        els.editorToolbarHost.addEventListener("keydown", (event) => {
            if (!state.isEditing || !state.editSession) return;
            const target = event.target;

            if (target?.id === "wysiwyg-link-input") {
                const shortcut = resolveEditorKeyShortcut(event, { inLinkInput: true });
                if (shortcut?.action === "apply-link") {
                    event.preventDefault();
                    event.stopPropagation();
                    applyLinkFromToolbar();
                } else if (shortcut?.action === "cancel-link") {
                    event.preventDefault();
                    event.stopPropagation();
                    closeLinkPopover({ restoreFocus: true });
                } else if (shortcut?.action === "save") {
                    event.preventDefault();
                    event.stopPropagation();
                    saveEditMode();
                }
                return;
            }

            const radioTarget = target?.closest?.('[role="radio"][data-editor-mode]');
            if (radioTarget) {
                const radios = Array.from(
                    els.editorToolbarHost.querySelectorAll('[role="radio"][data-editor-mode]:not(:disabled)'),
                );
                const idx = radios.indexOf(radioTarget);
                if (idx !== -1 && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
                    event.preventDefault();
                    event.stopPropagation();
                    let nextIdx = idx;
                    if (event.key === "Home") nextIdx = 0;
                    else if (event.key === "End") nextIdx = radios.length - 1;
                    else if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIdx = (idx + 1) % radios.length;
                    else nextIdx = (idx - 1 + radios.length) % radios.length;
                    const nextMode = radios[nextIdx].getAttribute("data-editor-mode");
                    switchEditorMode(nextMode, { focusEditor: false });
                    els.editorToolbarHost.querySelector(`[role="radio"][data-editor-mode="${nextMode}"]`)?.focus();
                    return;
                }
            }

            if (target?.id === "toolbar-heading-trigger" && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                event.preventDefault();
                event.stopPropagation();
                closeLinkPopover();
                const menu = document.getElementById("toolbar-heading-menu");
                if (menu) {
                    menu.hidden = false;
                    target.setAttribute("aria-expanded", "true");
                    syncToolbarActiveState();
                    const items = Array.from(menu.querySelectorAll(".toolbar-heading-menu-item"));
                    const checkedItem = items.find((el) => el.getAttribute("aria-checked") === "true");
                    (checkedItem || items[0])?.focus();
                }
                return;
            }

            const menuEl = document.getElementById("toolbar-heading-menu");
            if (menuEl && !menuEl.hidden && (target === menuEl || menuEl.contains(target) || target?.id === "toolbar-heading-trigger")) {
                if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    closeHeadingMenu();
                    document.getElementById("toolbar-heading-trigger")?.focus();
                    return;
                }
                const items = Array.from(menuEl.querySelectorAll(".toolbar-heading-menu-item"));
                const currIdx = items.indexOf(target);
                if (items.length > 0 && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                    event.preventDefault();
                    event.stopPropagation();
                    let nextIdx = 0;
                    if (event.key === "Home") nextIdx = 0;
                    else if (event.key === "End") nextIdx = items.length - 1;
                    else if (event.key === "ArrowDown") nextIdx = currIdx === -1 ? 0 : (currIdx + 1) % items.length;
                    else nextIdx = currIdx <= 0 ? items.length - 1 : currIdx - 1;
                    items[nextIdx]?.focus();
                }
            }
        });
    }

    els.contentContainer.addEventListener("keydown", (event) => {
        if (!state.isEditing) {
            if (
                event.key === "Enter" &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.altKey &&
                !event.shiftKey &&
                state.doc &&
                state.doc.id &&
                !state.savingTask
            ) {
                if (event.target?.matches?.(".doc-title.doc-editable-target")) {
                    event.preventDefault();
                    enterEditMode(null, { focusTarget: "title" });
                    return;
                }
                if (event.target?.matches?.(".markdown-body.doc-editable-target")) {
                    event.preventDefault();
                    enterEditMode(null, { focusTarget: "body" });
                }
            }
            return;
        }
        if (!state.editSession) return;
        const target = event.target;
        const surfaceEl = document.getElementById("wysiwyg-editor-surface");
        const rawEl = document.getElementById("raw-markdown-textarea");
        const inTitle = target?.id === "edit-title-input";
        const inRawEditor = Boolean(rawEl && target === rawEl);
        const inSurface = Boolean(surfaceEl && (target === surfaceEl || surfaceEl.contains(target)));

        const shortcut = resolveEditorKeyShortcut(event, { inSurface, inTitle, inRawEditor });
        if (!shortcut) return;

        if (shortcut.action === "save") {
            event.preventDefault();
            saveEditMode();
            return;
        }
        if (shortcut.action === "focus-body") {
            event.preventDefault();
            if (rawEl) rawEl.focus();
            else if (surfaceEl) surfaceEl.focus();
            return;
        }
        if (shortcut.action === "cancel-edit") {
            event.preventDefault();
            if (closeHeadingMenu({ restoreFocus: true })) return;
            if (closeLinkPopover({ restoreFocus: true })) return;
            cancelEditMode();
            return;
        }
        if (shortcut.action === "command") {
            event.preventDefault();
            handleToolbarCommand(shortcut.cmd);
            return;
        }
        if (shortcut.action === "indent-list" || shortcut.action === "outdent-list") {
            const block = getActiveBlockInSurface(surfaceEl);
            if (block && block.tagName === "LI") {
                event.preventDefault();
                markBlockDirty(block, surfaceEl);
                document.execCommand(shortcut.action === "outdent-list" ? "outdent" : "indent", false, null);
                markBlockDirty(getActiveBlockInSurface(surfaceEl) || block, surfaceEl);
                state.editSession.liveDomDirty = true;
                state.editSession.bodyDirty = true;
                persistActiveDraftIfDirty();
                syncToolbarActiveState();
            }
        }
    });

    els.contentContainer.addEventListener("input", (event) => {
        if (!state.isEditing || !state.editSession || state.editSession.saving) return;
        const surfaceEl = document.getElementById("wysiwyg-editor-surface");
        const rawEl = document.getElementById("raw-markdown-textarea");
        if (event.target.id === "edit-title-input") {
            state.editSession.titleDirty = true;
            persistActiveDraftIfDirty();
        } else if (rawEl && event.target === rawEl) {
            state.editSession.rawDirty = true;
            state.editSession.bodyDirty = true;
            autoResizeRawTextarea(rawEl);
            persistActiveDraftIfDirty();
        } else if (surfaceEl && (event.target === surfaceEl || surfaceEl.contains(event.target))) {
            if (event.target.closest?.("input.task-list-item-checkbox, input.task-checkbox")) {
                return;
            }
            state.editSession.liveDomDirty = true;
            state.editSession.bodyDirty = true;
            const targetNode = event.target !== surfaceEl ? event.target : getActiveBlockInSurface(surfaceEl);
            markBlockDirty(targetNode, surfaceEl);
            applyMarkdownInputRule(surfaceEl, { inputEvent: event });
            markBlockDirty(getActiveBlockInSurface(surfaceEl) || targetNode, surfaceEl);
            persistActiveDraftIfDirty();
            syncToolbarActiveState();
        }
    });

    els.contentContainer.addEventListener("change", async (event) => {
        const checkbox = event.target.closest("input.task-list-item-checkbox, input.task-checkbox");
        if (!checkbox) return;
        if (state.isEditing && state.editSession) {
            if (state.editSession.saving) {
                checkbox.checked = !checkbox.checked;
                return;
            }
            if (checkbox.checked) {
                checkbox.setAttribute("checked", "");
            } else {
                checkbox.removeAttribute("checked");
            }
            const surfaceEl = document.getElementById("wysiwyg-editor-surface");
            markBlockDirty(checkbox, surfaceEl);
            state.editSession.liveDomDirty = true;
            state.editSession.bodyDirty = true;
            persistActiveDraftIfDirty();
            return;
        }
        if (!state.doc || !state.doc.id) return;
        if (state.savingTask) {
            checkbox.checked = !checkbox.checked;
            return;
        }
        const taskIndex = Number.parseInt(checkbox.getAttribute("data-task-index") || "", 10);
        if (!Number.isInteger(taskIndex) || taskIndex < 0) {
            checkbox.checked = !checkbox.checked;
            return;
        }
        const nextChecked = Boolean(checkbox.checked);
        const previousDoc = { ...state.doc, raw: { ...(state.doc.raw || {}) } };
        if (
            previousDoc.baseSequence === undefined ||
            previousDoc.baseSequence === null ||
            String(previousDoc.baseSequence).trim() === ""
        ) {
            checkbox.checked = !nextChecked;
            setSyncState("error", "Error");
            const bannerEl = document.getElementById("doc-inline-banner");
            if (bannerEl) {
                bannerEl.innerHTML = `
                    <div class="error-banner" role="alert">
                        <strong>Could not save task change:</strong> Document revision is unavailable. Reload before editing.
                    </div>
                `;
            }
            return;
        }

        const taskEdit = buildTaskToggleEdit(previousDoc.markdown, taskIndex, nextChecked);
        const nextMarkdown = taskEdit ? taskEdit.markdown : toggleTaskMarkdown(previousDoc.markdown, taskIndex, nextChecked);
        if (!taskEdit || nextMarkdown === previousDoc.markdown) {
            checkbox.checked = !nextChecked;
            return;
        }

        const activeDocId = previousDoc.id;
        const taskSaveId = ++state.taskSaveId;
        interruptInFlightOverviewRefresh();
        const startContentGen = ++state.contentGen;
        const shouldRestoreFocus = document.activeElement === checkbox;
        state.savingTask = true;
        state.doc = {
            ...previousDoc,
            markdown: nextMarkdown,
            raw: { ...(previousDoc.raw || {}), markdown: nextMarkdown },
        };
        checkbox.disabled = true;
        const bannerEl = document.getElementById("doc-inline-banner");
        if (bannerEl) bannerEl.innerHTML = "";
        setSyncState("syncing", "Saving");

        let saveSucceeded = false;
        try {
            const scrollTop = els.mainPane.scrollTop;
            const result = await apiFetch("/api/doc", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    documentId: activeDocId,
                    markdown: nextMarkdown,
                    operation: taskEdit.operation,
                    expectedBaseSequence: previousDoc.baseSequence,
                }),
            });
            if (taskSaveId !== state.taskSaveId || startContentGen !== state.contentGen || !state.doc || state.doc.id !== activeDocId) return;
            const savedDoc = {
                ...(previousDoc.raw || {}),
                id: activeDocId,
                title: previousDoc.title,
                markdown: nextMarkdown,
                base_sequence: previousDoc.baseSequence,
                ...(result?.doc || result?.document || {}),
            };
            if (previousDoc.kind === "section") {
                const directChildren = Array.isArray(state.overview?.docs)
                    ? state.overview.docs.filter((d) => d && d.type !== "section" && (d.parent_id === activeDocId || (!d.parent_id && d.section_id === activeDocId)))
                    : [];
                state.loadedContentKey = `section:${JSON.stringify(savedDoc)}:${JSON.stringify(directChildren)}`;
                renderSectionArticle(savedDoc);
            } else {
                state.loadedContentKey = `document:${JSON.stringify(savedDoc)}`;
                renderDocumentArticle(savedDoc, activeDocId, "document");
            }
            els.mainPane.scrollTop = scrollTop;
            if (shouldRestoreFocus && (!document.activeElement || document.activeElement === document.body || document.activeElement === els.contentContainer)) {
                const replacementCheckbox = els.contentContainer.querySelector(
                    `input.task-list-item-checkbox[data-task-index="${taskIndex}"]`,
                );
                if (replacementCheckbox) {
                    replacementCheckbox.focus({ preventScroll: true });
                }
            }
            setSyncState("", "Live");
            saveSucceeded = true;
        } catch (error) {
            if (taskSaveId !== state.taskSaveId || startContentGen !== state.contentGen || !state.doc || state.doc.id !== activeDocId) return;
            state.doc = previousDoc;
            checkbox.checked = !nextChecked;
            setSyncState("error", error?.status === 409 ? "Conflict" : "Error");
            if (bannerEl) {
                bannerEl.innerHTML = `
                    <div class="error-banner" role="alert">
                        <strong>Could not save task change:</strong> ${esc(error.message || "Could not update task item.")}
                    </div>
                `;
            }
        } finally {
            checkbox.disabled = false;
            if (
                !saveSucceeded &&
                shouldRestoreFocus &&
                checkbox.isConnected &&
                (!document.activeElement || document.activeElement === document.body || document.activeElement === els.contentContainer)
            ) {
                checkbox.focus({ preventScroll: true });
            }
            if (taskSaveId === state.taskSaveId) {
                state.savingTask = false;
                if (state.pendingRefreshAfterSave) {
                    state.pendingRefreshAfterSave = false;
                    if (saveSucceeded) {
                        state.loadedContentKey = null;
                        refreshAll({ preserveScroll: true });
                    }
                }
            }
        }
    });

    document.addEventListener("selectionchange", () => {
        if (state.isEditing && state.editSession?.mode === "live") {
            syncToolbarActiveState();
        }
    });

    document.addEventListener("pointerdown", (event) => {
        const target = event.target;
        if (
            state.contextMenu &&
            !target?.closest?.("#sidebar-context-menu, #sidebar-context-submenu, [data-row-menu-kind]")
        ) {
            closeSidebarContextMenu();
        }
        if (!state.isEditing) return;
        if (!target?.closest?.(".toolbar-menu-anchor")) {
            closeHeadingMenu();
        }
        if (!target?.closest?.(".toolbar-popover-anchor")) {
            closeLinkPopover();
        }
    });

    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            if (state.deleteSectionDialog && !state.deleteSectionDialog.deleting && els.sectionDeleteBackdrop && !els.sectionDeleteBackdrop.hidden) {
                event.preventDefault();
                closeSectionDeleteDialog({ restoreFocus: true });
                return;
            }
            if (state.contextMenu && els.sidebarContextMenu && !els.sidebarContextMenu.hidden) {
                event.preventDefault();
                closeSidebarContextMenu({ restoreFocus: true });
                return;
            }
        }
        if (!state.isEditing && event.key === "Escape" && els.selectionHandoffPill && !els.selectionHandoffPill.hidden) {
            event.preventDefault();
            hideSelectionPill();
            if (typeof window.getSelection === "function") {
                window.getSelection()?.removeAllRanges();
            }
            return;
        }
        if (!state.isEditing || event.defaultPrevented) return;
        const shortcut = resolveEditorKeyShortcut(event);
        if (shortcut?.action === "save") {
            event.preventDefault();
            saveEditMode();
        } else if (shortcut?.action === "cancel-edit") {
            event.preventDefault();
            if (closeHeadingMenu({ restoreFocus: true })) return;
            if (closeLinkPopover({ restoreFocus: true })) return;
            cancelEditMode();
        }
    });

    els.refreshBtn.addEventListener("click", () => {
        if (!state.savingTask && !state.isEditing) {
            state.loadedContentKey = null;
        }
        refreshAll({ preserveScroll: true });
    });

    presencePoller = createPresencePoller({
        fetchPresence: () => apiFetch("/api/presence"),
        getTargetState: () => state.overview,
        isBusy: () => state.loading || state.savingTask || state.togglingStar || isMutatingSidebar() || Boolean(state.editSession?.saving),
        isDocumentHidden: () => Boolean(document.hidden),
        isSidebarVisible,
        onPresenceUpdated: () => buildSidebar(),
    });

    focusRefreshController = createFocusRefreshController({
        isIdle: () => Boolean(
            state.overview &&
            !state.loading &&
            !state.savingTask &&
            !state.isEditing &&
            !state.creatingDoc &&
            !state.togglingStar &&
            !isMutatingSidebar() &&
            !isRenamingOrMenuOpen(),
        ),
        isDocumentHidden: () => Boolean(document.hidden),
        onRefresh: () => refreshAll({ preserveScroll: true, quiet: true }),
    });

    window.addEventListener("focus", () => {
        focusRefreshController.onWindowFocus();
    });

    document.addEventListener("visibilitychange", () => {
        presencePoller.onVisibilityChange();
        focusRefreshController.onVisibilityChange();
    });

    if (typeof EventSource === "function" && token) {
        let hasConnectedOnce = false;
        const es = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
        es.onmessage = (ev) => {
            try {
                const payload = JSON.parse(ev.data);
                if (payload.type === "connected") {
                    const isReconnect = hasConnectedOnce;
                    hasConnectedOnce = true;
                    if (isReconnect || els.syncDot?.classList.contains("error")) {
                        if (!state.savingTask && !state.isEditing) {
                            state.loadedContentKey = null;
                        }
                        refreshAll({ preserveScroll: true, announceSelection: Boolean(state.selected) });
                    }
                } else if (payload.type === "target_updated") {
                    activeSidebarMutations.clear();
                    closeSidebarContextMenu();
                    closeSectionDeleteDialog();
                    state.renamingRow = null;
                    focusRefreshController?.reset();
                    persistActiveDraftIfDirty();
                    resetSelectionSyncForTargetChange();
                    hideSelectionPill();
                    setMainPaneFullBleed(false);
                    state.isEditing = false;
                    state.editSession = null;
                    state.savedLinkRange = null;
                    state.taskSaveId++;
                    state.savingTask = false;
                    state.pendingRefreshAfterSave = false;
                    state.doc = null;
                    state.htmlDoc = null;
                    state.overview = null;
                    state.activeTargetUrl = "";
                    state.selected = null;
                    state.confirmedSelection = null;
                    state.confirmedPassage = null;
                    syncHeaderSelectionChip();
                    state.contentCommitted = false;
                    state.loadedContentKey = null;
                    state.hydratedSelection = false;
                    refreshAll({ preserveScroll: false, announceSelection: true, forceRehydrateSelection: true });
                } else if (payload.type === "refresh") {
                    // Preserve state.loadedContentKey during background refreshes so unchanged HTML previews
                    // and Doodle camera viewports are not torn down by unrelated Noodle writes.
                    refreshAll({ preserveScroll: true });
                }
            } catch {
                // ignore malformed SSE events
            }
        };
    }

    presencePoller.start();
    refreshAll({ preserveScroll: false, announceSelection: true });
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
    initViewerApp();
}
