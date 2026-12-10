import { buildMarkdownPassageEdit, buildTaskToggleEdit, renderMarkdownToHtml, toggleTaskMarkdown } from "./markdown-render.mjs";
import {
    applyMarkdownInputRule,
    encodeMarkdownDestination,
    executeWysiwygCommand,
    getActiveBlockInSurface,
    markBlockDirty,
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

function formatStatusLabel(status) {
    if (!status) return "";
    return String(status).replace(/_/g, " ");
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

const previewCspMeta = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none';\">";

const svgIcons = {
    book: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M0 1.75A.75.75 0 0 1 .75 1h4.253c1.227 0 2.317.59 3 1.501A3.743 3.743 0 0 1 11.006 1h4.245a.75.75 0 0 1 .75.75v10.5a.75.75 0 0 1-.75.75h-4.507a2.25 2.25 0 0 0-1.591.659l-.622.621a.75.75 0 0 1-1.06 0l-.622-.621A2.25 2.25 0 0 0 5.258 13H.75a.75.75 0 0 1-.75-.75Zm7.251 10.324.004-5.073-.002-2.253A2.25 2.25 0 0 0 5.003 2.5H1.5v9h3.757a3.75 3.75 0 0 1 1.994.574ZM8.755 4.75l-.004 7.322a3.752 3.752 0 0 1 1.992-.572H14.5v-9h-3.495a2.25 2.25 0 0 0-2.25 2.25Z"></path></svg>',
    scale: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M8.75.75V2h.985c.304 0 .603.08.867.231l1.29.736c.038.022.08.033.124.033h2.234a.75.75 0 0 1 0 1.5h-.427l2.111 4.692a.75.75 0 0 1-.154.838l-.53-.53.529.531-.001.002-.002.002-.006.006-.006.005-.01.01-.045.04c-.21.176-.441.327-.686.45C14.556 10.78 13.88 11 13 11a4.498 4.498 0 0 1-2.023-.454 3.544 3.544 0 0 1-.686-.45l-.045-.04-.016-.015-.006-.006-.004-.004v-.001a.75.75 0 0 1-.154-.838L12.178 4.5h-.162c-.305 0-.604-.079-.868-.231l-1.29-.736a.245.245 0 0 0-.124-.033H8.75V13h2.5a.75.75 0 0 1 0 1.5h-6.5a.75.75 0 0 1 0-1.5h2.5V3.5h-.984a.245.245 0 0 0-.124.033l-1.289.737c-.265.15-.564.23-.869.23h-.162l2.112 4.692a.75.75 0 0 1-.154.838l-.53-.53.529.531-.001.002-.002.002-.006.006-.016.015-.045.04c-.21.176-.441.327-.686.45C4.556 10.78 3.88 11 3 11a4.498 4.498 0 0 1-2.023-.454 3.544 3.544 0 0 1-.686-.45l-.045-.04-.016-.015-.006-.006-.004-.004v-.001a.75.75 0 0 1-.154-.838L2.178 4.5H1.75a.75.75 0 0 1 0-1.5h2.234a.249.249 0 0 0 .125-.033l1.288-.737c.265-.15.564-.23.869-.23h.984V.75a.75.75 0 0 1 1.5 0Zm2.945 8.477c.285.135.718.273 1.305.273s1.02-.138 1.305-.273L13 6.327Zm-10 0c.285.135.718.273 1.305.273s1.02-.138 1.305-.273L3 6.327Z"></path></svg>',
    activity: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M1.5 8a6.5 6.5 0 1 1 13 0 6.5 6.5 0 0 1-13 0ZM8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0Zm.75 4.75a.75.75 0 0 0-1.5 0v3.5a.75.75 0 0 0 .37.65l2.5 1.5a.75.75 0 1 0 .76-1.29L8.75 7.82V4.75Z"></path></svg>',
    doc: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M2 1.75C2 .784 2.784 0 3.75 0h6.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16h-9.5A1.75 1.75 0 0 1 2 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h9.5a.25.25 0 0 0 .25-.25V6h-2.75A1.75 1.75 0 0 1 9 4.25V1.5Zm6.75.062V4.25c0 .138.112.25.25.25h2.688l-.011-.013-2.914-2.914-.013-.011Z"></path></svg>',
    board: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M1.75 1h12.5c.966 0 1.75.784 1.75 1.75v10.5A1.75 1.75 0 0 1 14.25 15H1.75A1.75 1.75 0 0 1 0 13.25V2.75C0 1.784.784 1 1.75 1ZM1.5 2.75v10.5c0 .138.112.25.25.25h12.5a.25.25 0 0 0 .25-.25V2.75a.25.25 0 0 0-.25-.25H1.75a.25.25 0 0 0-.25.25Z"></path></svg>',
    bookmark: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M3 2.75C3 1.784 3.784 1 4.75 1h6.5c.966 0 1.75.784 1.75 1.75v11.5a.75.75 0 0 1-1.227.579L8 11.722l-3.773 3.107A.751.751 0 0 1 3 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.91l3.023-2.489a.75.75 0 0 1 .954 0l3.023 2.49V2.75a.25.25 0 0 0-.25-.25Z"></path></svg>',
    chevronDown: '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M12.78 5.22a.749.749 0 0 1 0 1.06l-4.25 4.25a.749.749 0 0 1-1.06 0L3.22 6.28a.749.749 0 1 1 1.06-1.06L8 8.939l3.72-3.719a.749.749 0 0 1 1.06 0Z"></path></svg>',
    chevronRight: '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M6.22 3.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L9.94 8 6.22 4.28a.75.75 0 0 1 0-1.06Z"></path></svg>',
};

const decisionStatusLabels = {
    pending: "Opened",
    resolved: "Decided",
};

function renderBadgeStatus(status, labels = {}) {
    const safeStatus = safeClassToken(status);
    if (!status) return "";
    const label = Object.hasOwn(labels, status) ? labels[status] : formatStatusLabel(status);
    return `<span class="status-badge${safeStatus ? ` status-${safeStatus}` : ""}">${esc(label)}</span>`;
}

export function renderDecisionStatusBadge(status) {
    return renderBadgeStatus(status, decisionStatusLabels);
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

export function renderSidebarNavHtml({
    overview,
    selected: rawSelected,
    collapsedSectionIds = new Set(),
    collapsedDocIds = new Set(),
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
    const isHomeActive = selected.kind === "overview" || (selected.kind === "doc" && overviewId && selected.id === overviewId);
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
            <button type="button" class="nav-item${isHomeActive ? " active" : ""}${homePresenceHtml ? " has-trailing" : ""}" id="noodle-home-btn" data-select-kind="overview" data-select-id="${esc(overviewId || "")}" data-select-title="${esc(noodleTitle)}" title="${esc(noodleTitle)}">
                <span class="nav-item-label">
                    <span class="nav-row-icon noodle-book-icon" aria-hidden="true">${svgIcons.book}</span>
                    <span class="nav-item-title" id="header-title">${esc(noodleTitle)}</span>
                </span>
                <span class="nav-item-trailing" id="home-presence-slot">${homePresenceHtml}</span>
            </button>
            <button type="button" class="nav-item has-trailing${isDecisionsActive ? " active" : ""}" id="nav-decisions-btn" data-select-kind="decisions" data-select-title="Decisions" title="Decisions">
                <span class="nav-item-label">
                    <span class="nav-row-icon" aria-hidden="true">${svgIcons.scale}</span>
                    <span class="nav-item-title">Decisions</span>
                </span>
                <span class="nav-item-trailing">
                    <span class="count-badge" id="decisions-count">${decisions.length}</span>
                </span>
            </button>
            <button type="button" class="nav-item${statusUpdates.length > 0 ? " has-trailing" : ""}${isUpdatesActive ? " active" : ""}" id="nav-updates-btn" data-select-kind="updates" data-select-title="Updates" title="Updates">
                <span class="nav-item-label">
                    <span class="nav-row-icon" aria-hidden="true">${svgIcons.activity}</span>
                    <span class="nav-item-title">Updates</span>
                </span>
                <span class="nav-item-trailing">
                    ${statusUpdates.length > 0 ? `<span class="count-badge" id="updates-count">${statusUpdates.length}</span>` : ""}
                </span>
            </button>
        </div>
    `);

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

    const visited = new Set();
    function renderDocTree(parentId, depth, inSection = false) {
        const children = byParent.get(parentId) || [];
        for (const doc of children) {
            if (visited.has(doc.id)) continue;
            visited.add(doc.id);
            const isActive = selected.kind === "doc" && selected.id === doc.id;
            const pageType = doc.type || "document";
            const tag = pageType === "html" ? '<span class="type-tag">HTML</span>'
                : ["corkboard", "doodle"].includes(pageType) ? '<span class="type-tag">Doodle</span>' : "";
            const presenceHtml = renderPresencePills(participationsByDoc.get(doc.id) || []);
            const trailingHtml = `${presenceHtml}${tag}`;
            const hasSubPages = (byParent.get(doc.id) || []).length > 0;
            const isDocCollapsed = hasSubPages && collapsedDocIds.has(doc.id);
            const isLeafChild = (depth > 0 || inSection) && !hasSubPages;
            const indent = depth > 0 ? ` style="padding-left:${8 + depth * 14}px"` : "";
            const buttonHtml = `
                <button type="button" class="nav-item${isActive ? " active" : ""}${trailingHtml ? " has-trailing" : ""}"${hasSubPages ? "" : indent} data-select-kind="doc" data-select-id="${esc(doc.id)}" data-select-type="${esc(pageType)}" data-select-title="${esc(doc.title)}" title="${esc(doc.title)}">
                    <span class="nav-item-label${isLeafChild ? " leaf-page-label" : ""}">
                        <span class="nav-item-title">${esc(doc.title)}</span>
                    </span>
                    <span class="nav-item-trailing">${trailingHtml}</span>
                </button>
            `;
            if (hasSubPages) {
                const toggleActionLabel = `${isDocCollapsed ? "Expand" : "Collapse"} sub-pages for ${doc.title || "page"}`;
                navParts.push(`
                    <div class="nav-tree-row${isActive ? " active" : ""}"${indent}>
                        <button type="button" class="nav-tree-toggle" data-toggle-doc-children="${esc(doc.id)}" aria-expanded="${String(!isDocCollapsed)}" aria-label="${esc(toggleActionLabel)}" title="${esc(toggleActionLabel)}">
                            ${isDocCollapsed ? svgIcons.chevronRight : svgIcons.chevronDown}
                        </button>
                        ${buttonHtml}
                    </div>
                `);
            } else {
                navParts.push(buttonHtml);
            }
            if (hasSubPages && !isDocCollapsed) {
                renderDocTree(doc.id, depth + 1, inSection);
            }
        }
    }

    navParts.push('<div class="nav-group-label">Pages</div>');
    const rootDocs = byParent.get("__root__") || [];
    if (rootDocs.length > 0) {
        renderDocTree("__root__", 0, false);
    }

    for (const section of sections) {
        const safeColor = safeClassToken(section.color);
        const colorClass = safeColor ? ` bookmark-${safeColor}` : "";
        const statusHtml = renderBadgeStatus(section.status);
        const isCollapsed = collapsedSectionIds.has(section.id);
        navParts.push(`
            <button type="button" class="nav-section-header${isCollapsed ? " is-collapsed" : ""}" data-toggle-section-id="${esc(section.id)}" aria-expanded="${String(!isCollapsed)}">
                <span class="nav-section-left">
                    <span class="nav-section-chevron" aria-hidden="true">${isCollapsed ? svgIcons.chevronRight : svgIcons.chevronDown}</span>
                    <span class="bookmark-dot${colorClass}" aria-hidden="true">${svgIcons.bookmark}</span>
                    <span class="nav-item-title">${esc(section.title)}</span>
                </span>
                <span class="nav-item-trailing">${statusHtml}</span>
            </button>
        `);
        if (!isCollapsed) {
            renderDocTree(section.id, 0, true);
        }
    }

    if (rootDocs.length === 0 && sections.length === 0) {
        navParts.push('<div class="empty-state">No additional pages in this Noodle.</div>');
    }

    return navParts.join("");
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
    if (kind === "overview") return svgIcons.book;
    if (kind === "decision" || kind === "decisions") return svgIcons.scale;
    if (kind === "updates" || kind === "status_update") return svgIcons.activity;
    if (pageType === "html" || ["corkboard", "doodle"].includes(pageType)) return svgIcons.board;
    return svgIcons.doc;
}

function buildSandboxedHtmlSrcdoc(rawHtml) {
    return previewCspMeta + String(rawHtml ?? "");
}

function renderDoodle(board) {
    const shapes = Array.isArray(board?.shapes) ? board.shapes : [];
    const connectors = Array.isArray(board?.connectors) ? board.connectors : [];
    if (shapes.length === 0 && connectors.length === 0) {
        return '<div class="empty-state">This Doodle is empty.</div>';
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const shapeMap = new Map();
    for (const s of shapes) {
        shapeMap.set(s.id, s);
        const sx = Number(s.box?.x ?? 0);
        const sy = Number(s.box?.y ?? 0);
        const sw = Number(s.box?.width ?? 140);
        const sh = Number(s.box?.height ?? 60);
        minX = Math.min(minX, sx);
        minY = Math.min(minY, sy);
        maxX = Math.max(maxX, sx + sw);
        maxY = Math.max(maxY, sy + sh);
    }
    if (!Number.isFinite(minX)) {
        minX = 0; minY = 0; maxX = 800; maxY = 480;
    }
    const pad = 40;
    const viewX = minX - pad;
    const viewY = minY - pad;
    const viewW = Math.max(400, maxX - minX + pad * 2);
    const viewH = Math.max(260, maxY - minY + pad * 2);

    const svgParts = [
        `<div class="doodle-surface"><svg viewBox="${viewX} ${viewY} ${viewW} ${viewH}" width="100%" height="${Math.min(640, viewH)}" xmlns="http://www.w3.org/2000/svg">`,
    ];

    for (const c of connectors) {
        const src = shapeMap.get(c.source?.shape_id);
        const tgt = shapeMap.get(c.target?.shape_id);
        if (!src || !tgt) continue;
        const x1 = Number(src.box?.x ?? 0) + Number(src.box?.width ?? 120) / 2;
        const y1 = Number(src.box?.y ?? 0) + Number(src.box?.height ?? 60) / 2;
        const x2 = Number(tgt.box?.x ?? 0) + Number(tgt.box?.width ?? 120) / 2;
        const y2 = Number(tgt.box?.y ?? 0) + Number(tgt.box?.height ?? 60) / 2;
        svgParts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="var(--fg-muted)" stroke-width="2" />`);
        if (c.label) {
            const mx = (x1 + x2) / 2;
            const my = (y1 + y2) / 2 - 6;
            svgParts.push(`<text x="${mx}" y="${my}" text-anchor="middle" fill="var(--fg-muted)" font-size="11">${esc(c.label)}</text>`);
        }
    }

    for (const s of shapes) {
        const sx = Number(s.box?.x ?? 0);
        const sy = Number(s.box?.y ?? 0);
        const sw = Number(s.box?.width ?? 140);
        const sh = Number(s.box?.height ?? 60);
        const isSection = s.kind === "section";
        const fill = isSection ? "transparent" : "var(--bg-default)";
        const dash = isSection || s.line?.dashed ? ' stroke-dasharray="5,4"' : "";
        svgParts.push(
            `<g><rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="8" fill="${fill}" stroke="var(--border-default)" stroke-width="1.5"${dash}/>`,
            `<text x="${sx + sw / 2}" y="${sy + (isSection ? 20 : sh / 2 + 4)}" text-anchor="middle" fill="var(--fg-default)" font-size="12" font-weight="${isSection ? 600 : 500}">${esc(s.label || s.kind)}</text></g>`,
        );
    }

    svgParts.push("</svg></div>");
    return svgParts.join("");
}

function initViewerApp() {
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
        selected: null,
        doc: null,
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
        collapsedDocIds: new Set(),
        userToggledSidebar: false,
        pendingSelectionSync: false,
        loadedContentKey: null,
        sidebarSignature: null,
        overviewGen: 0,
        contentGen: 0,
        loading: false,
    };

    const els = {
        appShell: document.getElementById("app-shell"),
        sidebar: document.getElementById("sidebar"),
        sidebarResizer: document.getElementById("sidebar-resizer"),
        sidebarCollapseBtn: document.getElementById("sidebar-collapse-btn"),
        sidebarExpandBtn: document.getElementById("sidebar-expand-btn"),
        sidebarNav: document.getElementById("sidebar-nav"),
        mainPane: document.getElementById("main-pane"),
        pageHeaderIcon: document.getElementById("page-header-icon"),
        pageHeaderTitle: document.getElementById("page-header-title"),
        pageEditActions: document.getElementById("page-edit-actions"),
        contentContainer: document.getElementById("content-container"),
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

    function updatePageHeaderFrame({ title = "", kind = "overview", pageType = "document", isEditableMarkdown = false } = {}) {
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
            } else if (isEditableMarkdown) {
                els.pageEditActions.innerHTML = '<button type="button" class="btn" id="edit-doc-btn">Edit</button>';
            } else {
                els.pageEditActions.innerHTML = "";
            }
        }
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

    function persistCollapsedDocs() {
        const scope = getNoodleStorageScope();
        if (!scope) return;
        writeIdSetToStorage(`noodle-canvas-collapsed-docs:${scope}`, state.collapsedDocIds);
    }

    function hydrateCollapsedTreeState(overview, forceReset = false) {
        const scope = getNoodleStorageScope(overview);
        const isNewScope = scope && state.hydratedTreeNoodleKey !== scope;
        if (isNewScope) {
            state.hydratedTreeNoodleKey = scope;
            state.collapsedSectionIds = readIdSetFromStorage(`noodle-canvas-collapsed-sections:${scope}`);
            state.collapsedDocIds = readIdSetFromStorage(`noodle-canvas-collapsed-docs:${scope}`);
        } else if (!scope && forceReset) {
            state.collapsedSectionIds = new Set();
            state.collapsedDocIds = new Set();
        }
        if ((isNewScope || forceReset) && overview?.requestedDocumentId) {
            const chain = collectContainerChainForDoc(overview.docs, overview.requestedDocumentId);
            let changedSections = false;
            let changedDocs = false;
            for (const secId of chain.sectionIds) {
                if (state.collapsedSectionIds.delete(secId)) changedSections = true;
            }
            for (const docId of chain.docIds) {
                if (state.collapsedDocIds.delete(docId)) changedDocs = true;
            }
            if (changedSections) persistCollapsedSections();
            if (changedDocs) persistCollapsedDocs();
        }
    }

    function buildSidebar() {
        const overview = state.overview;
        if (!overview) return;

        const nextHtml = renderSidebarNavHtml({
            overview,
            selected: state.selected,
            collapsedSectionIds: state.collapsedSectionIds,
            collapsedDocIds: state.collapsedDocIds,
        });
        if (state.sidebarSignature === nextHtml) return;
        const navScrollTop = els.sidebarNav.scrollTop;
        const activeEl = document.activeElement;
        const focusedInNav = els.sidebarNav.contains(activeEl);
        const focusedToggleSection = focusedInNav ? activeEl.getAttribute("data-toggle-section-id") : null;
        const focusedToggleDoc = focusedInNav ? activeEl.getAttribute("data-toggle-doc-children") : null;
        const focusedKind = focusedInNav ? activeEl.getAttribute("data-select-kind") : null;
        const focusedId = focusedInNav ? activeEl.getAttribute("data-select-id") : null;

        state.sidebarSignature = nextHtml;
        els.sidebarNav.innerHTML = nextHtml;
        els.sidebarNav.scrollTop = navScrollTop;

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
            const buttons = els.sidebarNav.querySelectorAll("[data-select-kind]");
            for (const btn of buttons) {
                if (btn.getAttribute("data-select-kind") === focusedKind && (btn.getAttribute("data-select-id") || "") === (focusedId || "")) {
                    btn.focus({ preventScroll: true });
                    break;
                }
            }
        }
    }

    async function notifySelection(selection) {
        if (!selection) return;
        state.pendingSelectionSync = true;
        await apiFetch("/api/select", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(selection),
        });
        state.pendingSelectionSync = false;
    }

    function hydrateSelectionFromOverview(overview, forceReset = false) {
        if (state.hydratedSelection && !forceReset && state.selected) {
            return;
        }
        state.hydratedSelection = true;
        const active = overview.activeSelection;
        if (active && typeof active === "object" && ["overview", "doc", "decision", "decisions", "updates", "status_update"].includes(active.kind)) {
            state.selected = {
                kind: active.kind,
                id: active.id || active.document_id || active.decision_id || active.status_update_id || null,
                pageType: active.pageType || active.page_type || "document",
                title: active.title || "",
            };
        } else if (overview.requestedDocumentId) {
            state.selected = {
                kind: "doc",
                id: overview.requestedDocumentId,
                pageType: "document",
                title: "",
            };
        } else {
            state.selected = {
                kind: "overview",
                id: overview.noodle?.overview_document_id || null,
                pageType: "document",
                title: overview.noodle?.title || "",
            };
        }
        if (overview.requestedDocumentId && !state.userToggledSidebar) {
            setSidebarCollapsed(true);
        }
    }

    function renderDocumentArticle(doc, docId, kind) {
        const overview = state.overview || {};
        const displayTitle = doc.title || overview.noodle?.title || "Document";
        const selectedKind = state.selected?.kind || "doc";
        const isInteractiveDoc = kind === "document" && Boolean(docId);

        if (isInteractiveDoc) {
            state.doc = {
                id: docId,
                title: displayTitle,
                markdown: String(doc.markdown ?? ""),
                baseSequence: doc.base_sequence ?? doc.baseSequence ?? null,
                raw: doc,
            };
        } else {
            state.doc = null;
        }

        updatePageHeaderFrame({
            title: displayTitle,
            kind: selectedKind,
            pageType: kind === "document" ? "document" : kind,
            isEditableMarkdown: isInteractiveDoc,
        });

        let bodyHtml = "";
        if (kind === "html") {
            bodyHtml = `<iframe class="html-preview-frame" sandbox="" referrerpolicy="no-referrer" srcdoc="${esc(buildSandboxedHtmlSrcdoc(doc.html || ""))}"></iframe>`;
        } else if (kind === "doodle") {
            bodyHtml = renderDoodle(doc);
        } else {
            bodyHtml = `<div class="markdown-body">${renderMarkdownToHtml(doc.markdown || "", { interactiveTasks: isInteractiveDoc })}</div>`;
        }

        els.contentContainer.innerHTML = `
            <article>
                <header class="doc-header">
                    <h1 class="doc-title">${esc(displayTitle)}</h1>
                </header>
                <div id="doc-inline-banner"></div>
                ${bodyHtml}
            </article>
        `;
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

    function syncActiveEditorToSession() {
        if (!state.isEditing || !state.editSession) return;
        const titleEl = document.getElementById("edit-title-input");
        const surfaceEl = document.getElementById("wysiwyg-editor-surface");
        if (titleEl && state.editSession.titleDirty) {
            const rawTitle = "value" in titleEl && typeof titleEl.value === "string"
                ? titleEl.value
                : titleEl.textContent;
            state.editSession.title = String(rawTitle ?? "").replace(/[\r\n]+/g, " ").trim();
        }
        if (surfaceEl && state.editSession.bodyDirty) {
            const serialized = serializeEditableDomToMarkdown(surfaceEl, { sourceMarkdown: state.editSession.initialMarkdown });
            const trailingNewline = state.editSession.initialMarkdown.endsWith("\n") && !serialized.endsWith("\n") ? "\n" : "";
            state.editSession.markdown = serialized ? serialized + trailingNewline : "";
        }
    }

    function persistActiveDraftIfDirty() {
        if (!state.isEditing || !state.editSession) return;
        syncActiveEditorToSession();
        const isDirty = state.editSession.title !== state.editSession.initialTitle ||
            state.editSession.markdown !== state.editSession.initialMarkdown;
        if (isDirty) {
            state.unsavedDrafts.set(state.editSession.docId, { ...state.editSession, saving: false });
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
            }
        }
    }

    function enterEditMode(existingDraft = null, { focusTarget = "body" } = {}) {
        if (!state.doc || !state.doc.id || state.savingTask) return;
        const savedDraft = existingDraft || state.unsavedDrafts.get(state.doc.id);
        state.isEditing = true;
        state.editSession = savedDraft ? {
            ...savedDraft,
            saving: false,
            remoteUpdatedSequence: (state.doc.baseSequence !== undefined &&
                state.doc.baseSequence !== null &&
                String(state.doc.baseSequence) !== String(savedDraft.baseSequence))
                ? String(state.doc.baseSequence)
                : savedDraft.remoteUpdatedSequence,
        } : {
            docId: state.doc.id,
            initialTitle: state.doc.title,
            initialMarkdown: state.doc.markdown,
            title: state.doc.title,
            titleDirty: false,
            markdown: state.doc.markdown,
            bodyDirty: false,
            baseSequence: state.doc.baseSequence,
            remoteUpdatedSequence: null,
            error: null,
            saving: false,
        };

        updatePageHeaderFrame({
            title: state.editSession.title,
            kind: state.selected?.kind || "doc",
            pageType: "document",
            isEditableMarkdown: true,
        });

        const renderedBody = renderMarkdownToHtml(state.editSession.markdown, { interactiveTasks: true, includeBlockLines: true, includeSourceSpans: true }) || "<p><br></p>";

        els.contentContainer.innerHTML = `
            <article class="doc-article is-editing" id="edit-container">
                <header class="doc-header">
                    <h1 class="doc-title wysiwyg-title-editable" id="edit-title-input" contenteditable="true" role="textbox" aria-label="Document title" spellcheck="true">${esc(state.editSession.title)}</h1>
                </header>
                <div id="edit-notice-slot"></div>
                <div id="edit-error-slot"></div>
                ${renderWysiwygToolbarHtml({ baseSequence: state.editSession.baseSequence })}
                <div class="markdown-body wysiwyg-editor-surface" id="wysiwyg-editor-surface" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Document content" spellcheck="true">${renderedBody}</div>
            </article>
        `;

        updateEditModeBanners();
        const surfaceEl = document.getElementById("wysiwyg-editor-surface");
        if (surfaceEl) {
            baselineEditorSurfaceBlocks(surfaceEl, state.editSession.markdown);
        }
        const targetEl = focusTarget === "title"
            ? document.getElementById("edit-title-input")
            : surfaceEl;
        if (targetEl) {
            targetEl.focus();
        }
    }

    function cancelEditMode() {
        if (state.editSession?.saving) return;
        const hadRemoteUpdate = Boolean(state.editSession?.remoteUpdatedSequence);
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
            renderDocumentArticle({
                ...(state.doc.raw || {}),
                id: state.doc.id,
                title: state.doc.title,
                markdown: state.doc.markdown,
                base_sequence: state.doc.baseSequence,
            }, state.doc.id, "document");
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
        if (titleEl) titleEl.setAttribute("contenteditable", String(!busy));
        if (surfaceEl) {
            surfaceEl.setAttribute("contenteditable", String(!busy));
            for (const inputEl of surfaceEl.querySelectorAll("input, button, select, textarea")) {
                inputEl.disabled = busy;
            }
        }
        for (const btn of document.querySelectorAll(".wysiwyg-tool-btn")) {
            btn.disabled = busy;
        }
    }

    async function saveEditMode() {
        if (!state.isEditing || !state.editSession || state.editSession.saving) return;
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
        const submittedMarkdown = submittedSession.markdown;
        const markdownChanged = submittedSession.bodyDirty &&
            submittedMarkdown.replace(/\r\n/g, "\n").trimEnd() !== submittedSession.initialMarkdown.replace(/\r\n/g, "\n").trimEnd();
        const titleChanged = nextTitle !== submittedSession.initialTitle;

        if (!markdownChanged && !titleChanged) {
            state.unsavedDrafts.delete(docId);
            cancelEditMode();
            return;
        }

        submittedSession.saving = true;
        submittedSession.error = null;
        state.overviewGen++;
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
                if (state.editSession === submittedSession) {
                    const activeSurfaceEl = document.getElementById("wysiwyg-editor-surface");
                    if (activeSurfaceEl) {
                        activeSurfaceEl.innerHTML = renderMarkdownToHtml(submittedSession.initialMarkdown, {
                            interactiveTasks: true,
                            includeBlockLines: true,
                            includeSourceSpans: true,
                        }) || "<p><br></p>";
                        baselineEditorSurfaceBlocks(activeSurfaceEl, submittedSession.initialMarkdown);
                    }
                }
                if (updatedDoc.base_sequence !== undefined && updatedDoc.base_sequence !== null) {
                    submittedSession.baseSequence = updatedDoc.base_sequence;
                    if (state.editSession === submittedSession) {
                        const baseRevEl = document.getElementById("edit-base-rev-label");
                        if (baseRevEl) {
                            baseRevEl.textContent = `Editing Revision ${updatedDoc.base_sequence}`;
                        }
                    }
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
            state.loadedContentKey = `document:${JSON.stringify(updatedDoc)}`;
            renderDocumentArticle(updatedDoc, docId, "document");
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
        if (!state.isEditing || !state.editSession || state.editSession.saving) return;
        const surfaceEl = document.getElementById("wysiwyg-editor-surface");
        if (!surfaceEl) return;

        executeWysiwygCommand(cmd, {
            surfaceEl,
            onOpenLinkBar(savedRange) {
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
                state.editSession.bodyDirty = true;
                persistActiveDraftIfDirty();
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
        state.editSession.bodyDirty = true;
        persistActiveDraftIfDirty();
    }

    function renderDecisionsListView(overview) {
        state.doc = null;
        const decisions = Array.isArray(overview?.decisions) ? overview.decisions : [];
        const webUrl = overview?.noodle?.html_url || overview?.noodleUrl || "https://noodles.github.com";
        els.externalLink.href = webUrl;
        updatePageHeaderFrame({
            title: "Decisions",
            kind: "decisions",
            pageType: "decisions",
        });

        const cardsHtml = decisions.length === 0
            ? '<div class="empty-state">No decisions recorded in this Noodle yet.</div>'
            : `<div class="feed-list">${decisions.map((dec) => `
                <button type="button" class="feed-card" data-select-kind="decision" data-select-id="${esc(dec.id)}" data-select-title="${esc(dec.title)}">
                    <div class="feed-card-header">
                        <h3 class="feed-card-title">${esc(dec.title || "Decision")}</h3>
                        ${renderDecisionStatusBadge(dec.status)}
                    </div>
                    <div class="doc-meta">
                        ${dec.owner?.login ? `<span>Owner: @${esc(dec.owner.login)}</span>` : ""}
                        ${dec.author?.login ? `<span>Author: @${esc(dec.author.login)}</span>` : ""}
                        ${dec.target_date ? `<span>Target: ${esc(dec.target_date)}</span>` : ""}
                    </div>
                </button>
            `).join("")}</div>`;

        els.contentContainer.innerHTML = `
            <article>
                <header class="doc-header">
                    <h1 class="doc-title">Decisions</h1>
                </header>
                ${cardsHtml}
            </article>
        `;
    }

    function renderUpdatesListView(overview) {
        state.doc = null;
        const updatesUnavailable = overview?.statusUpdates === null && !Array.isArray(overview?.status_updates);
        const statusUpdates = Array.isArray(overview?.statusUpdates)
            ? overview.statusUpdates
            : Array.isArray(overview?.status_updates)
                ? overview.status_updates
                : [];
        const webUrl = overview?.noodle?.html_url || overview?.noodleUrl || "https://noodles.github.com";
        els.externalLink.href = webUrl;
        updatePageHeaderFrame({
            title: "Updates",
            kind: "updates",
            pageType: "updates",
        });

        const cardsHtml = updatesUnavailable
            ? '<div class="error-banner" role="alert"><strong>Could not load status updates:</strong> Status updates are temporarily unavailable.</div>'
            : statusUpdates.length === 0
                ? '<div class="empty-state">No status updates posted in this Noodle yet.</div>'
                : `<div class="feed-list">${statusUpdates.map((upd, idx) => {
                    const bodyMd = upd.markdown ?? upd.body ?? "";
                    const dateLabel = upd.created_at || upd.updated_at || upd.target_date || "";
                    const authorLogin = upd.author?.login || upd.user?.login || "";
                    return `
                        <section class="feed-card" data-status-update-id="${esc(upd.id || "")}">
                            <div class="feed-card-header">
                                <h3 class="feed-card-title">${esc(upd.title || "Status Update")}</h3>
                                ${renderBadgeStatus(upd.status)}
                            </div>
                            <div class="doc-meta" style="margin-bottom:10px">
                                ${authorLogin ? `<span>By @${esc(authorLogin)}</span>` : ""}
                                ${dateLabel ? `<span>${esc(dateLabel)}</span>` : ""}
                                ${upd.id ? `<button type="button" class="btn" data-select-kind="status_update" data-select-id="${esc(upd.id)}" data-select-title="${esc(upd.title || "Status Update")}">View update</button>` : ""}
                            </div>
                            ${bodyMd ? `<div class="markdown-body">${renderMarkdownToHtml(bodyMd, { idPrefix: `update-${idx}-task-label` })}</div>` : ""}
                        </section>
                    `;
                }).join("")}</div>`;

        els.contentContainer.innerHTML = `
            <article>
                <header class="doc-header">
                    <h1 class="doc-title">Updates</h1>
                </header>
                ${cardsHtml}
            </article>
        `;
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

        if (selected.kind === "status_update" && selected.id) {
            const data = await apiFetch(`/api/status-update?id=${encodeURIComponent(selected.id)}`);
            if (gen !== state.contentGen) return false;
            const upd = data.statusUpdate || data.status_update || {};
            const payloadKey = `status-update:${JSON.stringify(upd)}`;
            if (preserveScroll && state.loadedContentKey === payloadKey) return true;
            state.loadedContentKey = payloadKey;
            state.doc = null;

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
            if (preserveScroll) els.mainPane.scrollTop = scrollTop;
            return true;
        }

        if (selected.kind === "decision" && selected.id) {
            const data = await apiFetch(`/api/decision?id=${encodeURIComponent(selected.id)}`);
            if (gen !== state.contentGen) return false;
            const dec = data.decision || {};
            const payloadKey = `decision:${JSON.stringify(dec)}`;
            if (preserveScroll && state.loadedContentKey === payloadKey) return true;
            state.loadedContentKey = payloadKey;
            state.doc = null;

            const webUrl = overview.noodle?.html_url || overview.noodleUrl || "https://noodles.github.com";
            els.externalLink.href = webUrl;
            updatePageHeaderFrame({
                title: dec.title || "Decision",
                kind: "decision",
                pageType: "decision",
            });
            els.contentContainer.innerHTML = `
                <article>
                    <header class="doc-header">
                        <h1 class="doc-title">${esc(dec.title || "Decision")}</h1>
                        <div class="doc-meta">
                            ${renderDecisionStatusBadge(dec.status)}
                            ${dec.owner?.login ? `<span>Owner: @${esc(dec.owner.login)}</span>` : ""}
                            ${dec.author?.login ? `<span>Author: @${esc(dec.author.login)}</span>` : ""}
                            ${dec.target_date ? `<span>Target: ${esc(dec.target_date)}</span>` : ""}
                        </div>
                    </header>
                    <div class="markdown-body">${renderMarkdownToHtml(dec.markdown || "")}</div>
                </article>
            `;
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
            state.doc = null;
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

        renderDocumentArticle(doc, docId, result.kind);
        if (result.kind === "document" && state.unsavedDrafts.has(docId)) {
            enterEditMode(state.unsavedDrafts.get(docId));
        }
        if (preserveScroll) els.mainPane.scrollTop = scrollTop;
        return true;
    }

    async function refreshAll({ preserveScroll = true, announceSelection = false, forceRehydrateSelection = false } = {}) {
        if ((state.savingTask || state.editSession?.saving) && !forceRehydrateSelection) {
            state.pendingRefreshAfterSave = true;
            return;
        }
        state.pendingRefreshAfterSave = false;
        const overviewGen = ++state.overviewGen;
        const contentGen = ++state.contentGen;
        state.loading = true;
        setSyncState("syncing", "Syncing");
        try {
            const overview = await apiFetch("/api/noodle");
            if (overviewGen !== state.overviewGen) return;
            if (Array.isArray(overview.agentParticipations)) {
                presencePoller?.invalidateInFlight();
            }
            const prevOverview = state.overview;
            if (prevOverview && prevOverview.noodle?.id && prevOverview.noodle.id === overview.noodle?.id) {
                if (overview.statusUpdates === null && Array.isArray(prevOverview.statusUpdates)) {
                    overview.statusUpdates = prevOverview.statusUpdates;
                }
                if (overview.agentParticipations === null && Array.isArray(prevOverview.agentParticipations)) {
                    overview.agentParticipations = prevOverview.agentParticipations;
                }
            }
            state.overview = overview;
            const noodleTitle = overview.noodle?.title || "Noodle / Doc";
            document.title = noodleTitle;

            hydrateCollapsedTreeState(overview, forceRehydrateSelection);
            hydrateSelectionFromOverview(overview, forceRehydrateSelection);

            if (state.selected.kind === "overview" && overview.noodle?.overview_document_id) {
                state.selected.id = overview.noodle.overview_document_id;
                state.selected.title = noodleTitle;
            } else if (state.selected.kind === "doc" && state.selected.id) {
                const found = (overview.docs || []).find((d) => d.id === state.selected.id);
                if (found) {
                    state.selected.pageType = found.type || "document";
                    state.selected.title = found.title || "";
                }
            }

            buildSidebar();
            if (contentGen !== state.contentGen) return;
            const committed = await loadSelectedContent({ preserveScroll, gen: contentGen });
            if (!committed || contentGen !== state.contentGen) return;

            if (announceSelection || state.pendingSelectionSync) {
                await notifySelection(state.selected);
                if (contentGen !== state.contentGen) return;
            }

            setSyncState("", "Live");
        } catch (error) {
            if (overviewGen !== state.overviewGen) return;
            if (contentGen !== state.contentGen) return;
            setSyncState("error", "Offline");
            if (!state.isEditing) {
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

    async function handleSelectItem({ kind, id, pageType = "document", title = "" }) {
        if (!state.overview) return;
        const gen = ++state.contentGen;
        persistActiveDraftIfDirty();
        state.isEditing = false;
        state.editSession = null;
        state.savedLinkRange = null;
        state.taskSaveId++;
        state.savingTask = false;
        state.pendingRefreshAfterSave = false;
        state.doc = null;
        state.selected = { kind, id, pageType, title };
        state.pendingSelectionSync = true;
        state.loadedContentKey = null;
        updatePageHeaderFrame({ title, kind, pageType, isEditableMarkdown: false });
        buildSidebar();
        try {
            setSyncState("syncing", "Loading");
            const committed = await loadSelectedContent({ preserveScroll: false, gen });
            if (!committed || gen !== state.contentGen) return;
            await notifySelection(state.selected);
            if (gen !== state.contentGen) return;
            setSyncState("", "Live");
        } catch (error) {
            if (gen !== state.contentGen) return;
            state.loadedContentKey = null;
            setSyncState("error", "Error");
            els.contentContainer.innerHTML = `
                <div class="error-banner" role="alert">
                    <strong>Could not load page:</strong> ${esc(error.message || "Unknown error")}
                </div>
            `;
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
        const sectionToggle = event.target.closest("[data-toggle-section-id]");
        if (sectionToggle) {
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
            const docId = docToggle.getAttribute("data-toggle-doc-children");
            if (docId) {
                if (state.collapsedDocIds.has(docId)) {
                    state.collapsedDocIds.delete(docId);
                } else {
                    state.collapsedDocIds.add(docId);
                }
                persistCollapsedDocs();
                buildSidebar();
            }
            return;
        }

        const button = event.target.closest("[data-select-kind]");
        if (!button) return;
        const kind = button.getAttribute("data-select-kind");
        const id = button.getAttribute("data-select-id") || null;
        const pageType = button.getAttribute("data-select-type") || "document";
        const title = button.getAttribute("data-select-title") || "";
        handleSelectItem({ kind, id, pageType, title });
    });

    els.mainPane.addEventListener("click", (event) => {
        const selectCard = event.target.closest("[data-select-kind]");
        if (selectCard && !state.isEditing) {
            const kind = selectCard.getAttribute("data-select-kind");
            const id = selectCard.getAttribute("data-select-id") || null;
            const pageType = selectCard.getAttribute("data-select-type") || "document";
            const title = selectCard.getAttribute("data-select-title") || "";
            handleSelectItem({ kind, id, pageType, title });
            return;
        }
        const toolBtn = event.target.closest("[data-wysiwyg-cmd]");
        if (toolBtn) {
            event.preventDefault();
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
            const linkBar = document.getElementById("wysiwyg-link-bar");
            if (linkBar) linkBar.hidden = true;
            return;
        }
        if (event.target.closest("#edit-doc-btn")) {
            enterEditMode();
            return;
        }
        if (
            !state.isEditing &&
            state.doc &&
            state.doc.id &&
            !state.savingTask &&
            !event.target.closest("a, input, button, select, textarea, label") &&
            !(window.getSelection && window.getSelection()?.toString())
        ) {
            if (event.target.closest(".doc-title")) {
                enterEditMode(null, { focusTarget: "title" });
                return;
            }
            if (event.target.closest(".markdown-body")) {
                enterEditMode(null, { focusTarget: "body" });
                return;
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

    els.contentContainer.addEventListener("keydown", (event) => {
        if (!state.isEditing || !state.editSession) return;
        const target = event.target;
        const surfaceEl = document.getElementById("wysiwyg-editor-surface");
        const inTitle = target?.id === "edit-title-input";
        const inLinkInput = target?.id === "wysiwyg-link-input";
        const inSurface = Boolean(surfaceEl && (target === surfaceEl || surfaceEl.contains(target)));

        const shortcut = resolveEditorKeyShortcut(event, { inSurface, inTitle, inLinkInput });
        if (!shortcut) return;

        if (shortcut.action === "save") {
            event.preventDefault();
            saveEditMode();
            return;
        }
        if (shortcut.action === "focus-body") {
            event.preventDefault();
            if (surfaceEl) surfaceEl.focus();
            return;
        }
        if (shortcut.action === "apply-link") {
            event.preventDefault();
            applyLinkFromToolbar();
            return;
        }
        if (shortcut.action === "cancel-link") {
            event.preventDefault();
            const linkBar = document.getElementById("wysiwyg-link-bar");
            if (linkBar) linkBar.hidden = true;
            if (surfaceEl) surfaceEl.focus();
            return;
        }
        if (shortcut.action === "cancel-edit") {
            event.preventDefault();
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
                state.editSession.bodyDirty = true;
                persistActiveDraftIfDirty();
            }
        }
    });

    els.contentContainer.addEventListener("input", (event) => {
        if (!state.isEditing || !state.editSession || state.editSession.saving) return;
        const surfaceEl = document.getElementById("wysiwyg-editor-surface");
        if (event.target.id === "edit-title-input") {
            state.editSession.titleDirty = true;
            persistActiveDraftIfDirty();
        } else if (surfaceEl && (event.target === surfaceEl || surfaceEl.contains(event.target))) {
            if (event.target.closest?.("input.task-list-item-checkbox, input.task-checkbox")) {
                return;
            }
            state.editSession.bodyDirty = true;
            const targetNode = event.target !== surfaceEl ? event.target : getActiveBlockInSurface(surfaceEl);
            markBlockDirty(targetNode, surfaceEl);
            applyMarkdownInputRule(surfaceEl, { inputEvent: event });
            markBlockDirty(getActiveBlockInSurface(surfaceEl) || targetNode, surfaceEl);
            persistActiveDraftIfDirty();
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
        state.overviewGen++;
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
            state.loadedContentKey = `document:${JSON.stringify(savedDoc)}`;
            renderDocumentArticle(savedDoc, activeDocId, "document");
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

    document.addEventListener("keydown", (event) => {
        if (!state.isEditing || event.defaultPrevented) return;
        const shortcut = resolveEditorKeyShortcut(event);
        if (shortcut?.action === "save") {
            event.preventDefault();
            saveEditMode();
        } else if (shortcut?.action === "cancel-edit") {
            event.preventDefault();
            const linkBar = document.getElementById("wysiwyg-link-bar");
            if (linkBar && !linkBar.hidden) {
                linkBar.hidden = true;
            } else {
                cancelEditMode();
            }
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
        isBusy: () => state.loading || state.savingTask || Boolean(state.editSession?.saving),
        isDocumentHidden: () => Boolean(document.hidden),
        isSidebarVisible,
        onPresenceUpdated: () => buildSidebar(),
    });

    document.addEventListener("visibilitychange", () => {
        presencePoller.onVisibilityChange();
    });

    if (typeof EventSource === "function" && token) {
        const es = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
        es.onmessage = (ev) => {
            try {
                const payload = JSON.parse(ev.data);
                if (payload.type === "target_updated") {
                    persistActiveDraftIfDirty();
                    state.isEditing = false;
                    state.editSession = null;
                    state.savedLinkRange = null;
                    state.taskSaveId++;
                    state.savingTask = false;
                    state.pendingRefreshAfterSave = false;
                    state.doc = null;
                    state.overview = null;
                    state.loadedContentKey = null;
                    state.hydratedSelection = false;
                    refreshAll({ preserveScroll: false, announceSelection: true, forceRehydrateSelection: true });
                } else if (payload.type === "refresh") {
                    if (!state.savingTask && !state.isEditing) {
                        state.loadedContentKey = null;
                    }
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
