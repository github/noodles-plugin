function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export function renderViewerHtml({
    initialTitle = "Noodle / Doc",
} = {}) {
    const escapedTitle = escapeHtml(initialTitle);
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="frame-src 'self'; object-src 'none'; base-uri 'self';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapedTitle}</title>
<link rel="stylesheet" href="/assets/viewer.css">
</head>
<body>
<div class="app-shell" id="app-shell">
    <aside class="sidebar" id="sidebar">
        <div class="workstream-sidebar-header noodle-nav-header">
            <div class="workstream-brand">
                <span class="workstream-brand-icon" aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M1 5.50025C3.5 11.5 4 2.00047 8.955 4.09083C9.6537 4.38559 10.196 4.95332 10.5991 5.70469C6.09414 9.46092 2.95039 17.9935 6.345 19.6833C10.3436 21.6737 13.0546 10.2819 10.5991 5.70469C12.2717 4.31003 14.132 3.57384 15.915 4.09083C22.5 6.00023 11.83 16.8664 15.915 19.6833C20 22.5002 23 13.0002 23 13.0002" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg>
                </span>
                <span class="workstream-brand-label">Noodles</span>
            </div>
            <button type="button" class="icon-btn" id="sidebar-collapse-btn" title="Collapse navigation" aria-label="Collapse navigation" aria-controls="sidebar" aria-expanded="true">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M13.417 1.25H2.583C1.986 1.25 1.25 1.986 1.25 2.583v10.834C1.25 14.014 1.986 14.75 2.583 14.75h10.834c.736 0 1.333-.597 1.333-1.333V2.583C14.75 1.986 14.014 1.25 13.417 1.25" stroke="currentColor" stroke-width="1.333" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M6.6 1.8v12.4" stroke="currentColor" stroke-width="1.333" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>
            </button>
        </div>
        <nav class="sidebar-nav workstream-navigation" id="sidebar-nav" aria-label="Noodle navigation">
            <div class="workstream-top-nav">
                <button type="button" class="nav-item active" id="noodle-home-btn" data-select-kind="overview" data-select-id="" data-select-title="${escapedTitle}" title="${escapedTitle}">
                    <span class="nav-item-label">
                        <span class="nav-row-icon noodle-home-icon" aria-hidden="true">
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M6.906.664a1.749 1.749 0 0 1 2.187 0l5.25 4.2c.415.332.657.835.657 1.367v7.019A1.75 1.75 0 0 1 13.25 15h-3.5a.75.75 0 0 1-.75-.75V9H7v5.25a.75.75 0 0 1-.75.75h-3.5A1.75 1.75 0 0 1 1 13.25V6.23c0-.531.242-1.034.657-1.366l5.25-4.2Zm1.25 1.171a.25.25 0 0 0-.312 0l-5.25 4.2a.25.25 0 0 0-.094.196v7.019c0 .138.112.25.25.25H5.5V8.25a.75.75 0 0 1 .75-.75h3.5a.75.75 0 0 1 .75.75v5.25h2.75a.25.25 0 0 0 .25-.25V6.23a.25.25 0 0 0-.094-.195Z"></path></svg>
                        </span>
                        <span class="nav-item-title" id="header-title">${escapedTitle}</span>
                    </span>
                    <span class="nav-item-trailing" id="home-presence-slot"></span>
                </button>
            </div>
        </nav>
        <div class="sidebar-resizer" id="sidebar-resizer" role="separator" aria-orientation="vertical" aria-label="Resize sidebar" aria-valuemin="160" aria-valuemax="440" aria-valuenow="240" tabindex="0"></div>
    </aside>
    <main class="main-pane" id="main-pane">
        <header class="noodles-page-header-frame" id="page-header-frame">
            <div class="page-header-left">
                <button type="button" class="icon-btn" id="sidebar-expand-btn" title="Expand navigation" aria-label="Expand navigation" aria-controls="sidebar" aria-expanded="false" hidden>
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M13.417 1.25H2.583C1.986 1.25 1.25 1.986 1.25 2.583v10.834C1.25 14.014 1.986 14.75 2.583 14.75h10.834c.736 0 1.333-.597 1.333-1.333V2.583C14.75 1.986 14.014 1.25 13.417 1.25" stroke="currentColor" stroke-width="1.333" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M4.8 5v6" stroke="currentColor" stroke-width="1.333" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>
                </button>
                <div class="page-header-tab" id="page-header-tab">
                    <span id="page-header-icon" aria-hidden="true"></span>
                    <span class="page-header-tab-title" id="page-header-title"></span>
                </div>
            </div>
            <div class="page-header-actions">
                <div class="sync-pill" id="sync-status" title="Live sync status">
                    <span class="sync-dot" id="sync-dot"></span>
                    <span id="sync-label">Connecting</span>
                </div>
                <div class="selection-context-chip" id="header-selection-chip" hidden>
                    <span class="selection-context-chip-label" id="header-selection-chip-label"></span>
                    <button type="button" class="selection-context-chip-clear" id="clear-selection-chip-btn" title="Clear selected passage" aria-label="Clear selected passage">
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.749.749 0 0 1 1.275.326.749.749 0 0 1-.215.734L9.06 8l3.22 3.22a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L8 9.06l-3.22 3.22a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z"></path></svg>
                    </button>
                </div>
                <div class="doc-header-actions" id="page-edit-actions"></div>
                <button type="button" class="icon-btn star-page-btn" id="star-page-btn" title="Star page" aria-label="Star page" aria-pressed="false" hidden>
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.751.751 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Zm0 2.445L6.615 5.5a.75.75 0 0 1-.564.41l-3.097.45 2.24 2.184a.75.75 0 0 1 .216.664l-.528 3.084 2.769-1.456a.75.75 0 0 1 .698 0l2.77 1.456-.53-3.084a.75.75 0 0 1 .216-.664l2.24-2.183-3.096-.45a.75.75 0 0 1-.564-.41L8 2.694Z"></path></svg>
                </button>
                <button type="button" class="icon-btn" id="refresh-btn" title="Refresh now" aria-label="Refresh now">
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M1.705 8.005a.75.75 0 0 1 .834.656 5.5 5.5 0 0 0 9.592 2.97l-1.204-1.204a.25.25 0 0 1 .177-.427h3.646a.25.25 0 0 1 .25.25v3.646a.25.25 0 0 1-.427.177l-1.38-1.38A7.002 7.002 0 0 1 1.05 8.84a.75.75 0 0 1 .656-.834ZM8 2.5a5.487 5.487 0 0 0-4.131 1.869l1.204 1.204A.25.25 0 0 1 4.896 6H1.25A.25.25 0 0 1 1 5.75V2.104a.25.25 0 0 1 .427-.177l1.38 1.38A7.002 7.002 0 0 1 14.95 7.16a.75.75 0 0 1-1.49.178A5.5 5.5 0 0 0 8 2.5Z"></path></svg>
                </button>
                <a class="icon-btn" id="external-link" href="https://noodles.github.com" target="_blank" rel="noopener noreferrer" title="Open on GitHub" aria-label="Open on GitHub">
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M3.75 2h3.5a.75.75 0 0 1 0 1.5h-3.5a.25.25 0 0 0-.25.25v8.5c0 .138.112.25.25.25h8.5a.25.25 0 0 0 .25-.25v-3.5a.75.75 0 0 1 1.5 0v3.5A1.75 1.75 0 0 1 12.25 14h-8.5A1.75 1.75 0 0 1 2 12.25v-8.5C2 2.784 2.784 2 3.75 2Zm6.854-1h4.146a.25.25 0 0 1 .25.25v4.146a.25.25 0 0 1-.427.177L13.03 4.03 9.28 7.78a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042l3.75-3.75-1.543-1.543A.25.25 0 0 1 10.604 1Z"></path></svg>
                </a>
            </div>
        </header>
        <div class="editor-toolbar-host" id="editor-toolbar-host" hidden></div>
        <span id="doc-edit-hint" hidden>Press Enter to edit</span>
        <div class="content-container" id="content-container">
            <div class="empty-state">Loading Noodle&hellip;</div>
        </div>
        <div class="selection-handoff-pill" id="selection-handoff-pill" role="toolbar" aria-label="Selected text actions" hidden>
            <button type="button" class="selection-pill-btn selection-pill-primary" id="selection-add-to-chat-btn">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M1.75 1h8.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 10.25 10H7.061l-2.574 2.573A1.458 1.458 0 0 1 2 11.543V10h-.25A1.75 1.75 0 0 1 0 8.25v-5.5C0 1.784.784 1 1.75 1ZM1.5 2.75v5.5c0 .138.112.25.25.25h1a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h3.5a.25.25 0 0 0 .25-.25v-5.5a.25.25 0 0 0-.25-.25h-8.5a.25.25 0 0 0-.25.25Zm13 2a.25.25 0 0 0-.25-.25h-.5a.75.75 0 0 1 0-1.5h.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 14.25 12H14v1.543a1.458 1.458 0 0 1-2.487 1.03L9.22 12.28a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215l2.22 2.22v-2.19a.75.75 0 0 1 .75-.75h1a.25.25 0 0 0 .25-.25Z"></path></svg>
                <span>Add to chat</span>
            </button>
            <span class="selection-pill-divider" aria-hidden="true"></span>
            <button type="button" class="selection-pill-btn selection-pill-icon" id="selection-copy-quote-btn" title="Copy Markdown quote" aria-label="Copy Markdown quote">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Z"></path><path d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"></path></svg>
            </button>
        </div>
    </main>
    <div class="sidebar-context-menu" id="sidebar-context-menu" role="menu" aria-label="Sidebar item actions" hidden></div>
    <div class="sidebar-submenu" id="sidebar-context-submenu" role="menu" aria-label="Section options" hidden></div>
    <div class="modal-backdrop" id="section-delete-backdrop" hidden></div>
</div>
<script type="module" src="/assets/viewer-app.mjs"></script>
</body>
</html>
`;
}
