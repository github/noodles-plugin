import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import {
    buildActiveTarget,
    extractTargetCoordinates,
    NoodleApiError,
    patchNoodleDoc,
    validateDocumentUuid,
    validateIdSegment,
    validateSelectionInput,
} from "./noodle-api.mjs";
import { isValidCanvasToken } from "./target-store.mjs";
import { renderViewerHtml } from "./viewer-html.mjs";

export { isValidCanvasToken };
export const canvasTokenHeader = "x-noodles-canvas-token";
export const viewerDocumentCsp = "frame-src 'self'; object-src 'none'; base-uri 'self';";
export const htmlPreviewCsp = [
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
const maxRequestBodyBytes = 32768;
const maxDocBodyBytes = 1048576;

const staticAssets = new Map([
    ["/assets/viewer.css", {
        url: new URL("./viewer.css", import.meta.url),
        contentType: "text/css; charset=utf-8",
    }],
    ["/assets/viewer-app.mjs", {
        url: new URL("./viewer-app.mjs", import.meta.url),
        contentType: "text/javascript; charset=utf-8",
    }],
    ["/assets/markdown-render.mjs", {
        url: new URL("./markdown-render.mjs", import.meta.url),
        contentType: "text/javascript; charset=utf-8",
    }],
    ["/assets/viewer-editor.mjs", {
        url: new URL("./viewer-editor.mjs", import.meta.url),
        contentType: "text/javascript; charset=utf-8",
    }],
]);

export class CanvasAuthToken {
    constructor(value) {
        this.value = isValidCanvasToken(value) ? value : randomBytes(32).toString("hex");
        this.bytes = Buffer.from(this.value, "utf8");
    }

    matches(candidate) {
        if (typeof candidate !== "string") return false;
        const supplied = Buffer.from(candidate, "utf8");
        return supplied.length === this.bytes.length && timingSafeEqual(supplied, this.bytes);
    }
}

function checkOrigin(req, origin) {
    const expectedHost = new URL(origin).host;
    return req.headers.host === expectedHost &&
        (req.headers.origin === undefined || req.headers.origin === origin);
}

function checkApiFetchSite(req) {
    const secFetchSite = req.headers["sec-fetch-site"];
    return typeof secFetchSite !== "string" || secFetchSite === "same-origin" || secFetchSite === "none";
}

function assertExpectedTargetUrl(rawExpectedTargetUrl, requestTarget, currentTarget, actionPhrase) {
    if (rawExpectedTargetUrl === undefined || rawExpectedTargetUrl === null || rawExpectedTargetUrl === "") {
        return;
    }
    if (typeof rawExpectedTargetUrl !== "string") {
        throw new NoodleApiError("Invalid expectedTargetUrl.", 400);
    }
    if (rawExpectedTargetUrl !== currentTarget?.url || requestTarget?.url !== currentTarget?.url) {
        throw new NoodleApiError(`The Noodle Canvas target changed. Refresh before ${actionPhrase}.`, 409);
    }
}

async function parseJsonRequestBody(req, { required = true, maxBytes = maxRequestBodyBytes } = {}) {
    const contentType = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    if (contentType !== "application/json") {
        if (!required) return {};
        throw new NoodleApiError("Unsupported Media Type: expected application/json.", 415);
    }
    return readJsonBody(req, maxBytes);
}

function parseValidatedSegment(rawValue, { missingMessage, label = "document ID" }) {
    let decoded = "";
    try {
        decoded = decodeURIComponent(String(rawValue ?? ""));
    } catch {
        throw new NoodleApiError(`Invalid ${label}.`, 400);
    }
    if (!decoded) {
        throw new NoodleApiError(missingMessage, 400);
    }
    return validateIdSegment(decoded, label);
}

function listenOnLoopback(server, port) {
    return new Promise((resolve, reject) => {
        const onListening = () => {
            server.removeListener("error", onError);
            resolve();
        };
        const onError = (error) => {
            server.removeListener("listening", onListening);
            reject(error);
        };
        server.once("listening", onListening);
        server.once("error", onError);
        server.listen(port, "127.0.0.1");
    });
}

function writeJson(res, status, payload) {
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(payload));
}

async function readJsonBody(req, maxBytes = maxRequestBodyBytes) {
    let totalBytes = 0;
    const chunks = [];
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > maxBytes) {
            throw new NoodleApiError("Request body exceeded maximum size.", 413);
        }
        chunks.push(buf);
    }
    const text = Buffer.concat(chunks).toString("utf8").trim();
    if (!text) return {};
    try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new NoodleApiError("Invalid JSON request body.", 400);
        }
        return parsed;
    } catch (error) {
        if (error instanceof NoodleApiError) throw error;
        throw new NoodleApiError("Invalid JSON request body.", 400);
    }
}

export async function startNoodleCanvasServer({
    initialTarget,
    initialSelection,
    preferredPort,
    tokenValue,
    apiClient,
    onActiveTargetChanged,
    onNoodleMutated,
}) {
    const sseClients = new Set();
    let currentTarget = initialTarget;
    let activeSelection = null;
    let hasExplicitSelection = false;

    if (initialSelection && typeof initialSelection === "object") {
        try {
            activeSelection = validateSelectionInput(initialSelection);
            hasExplicitSelection = true;
        } catch {
            activeSelection = null;
            hasExplicitSelection = false;
        }
    }

    if (!activeSelection) {
        const coords = extractTargetCoordinates(initialTarget);
        if (coords.documentId) {
            activeSelection = { kind: "doc", id: coords.documentId };
        }
    }

    function getEffectiveTarget() {
        return hasExplicitSelection && activeSelection
            ? buildActiveTarget(currentTarget, activeSelection)
            : currentTarget;
    }

    function broadcastEvent(event) {
        const data = `data: ${JSON.stringify(event)}\n\n`;
        for (const client of sseClients) {
            try {
                client.write(data);
            } catch {
                sseClients.delete(client);
            }
        }
    }

    function updateTarget(nextTarget) {
        const sameTargetUrl = currentTarget?.url === nextTarget?.url;
        if (!sameTargetUrl) {
            cachedHtmlDocs.clear();
        }
        currentTarget = nextTarget;
        if (!sameTargetUrl || !activeSelection) {
            hasExplicitSelection = false;
            const nextCoords = extractTargetCoordinates(nextTarget);
            activeSelection = nextCoords.documentId
                ? { kind: "doc", id: nextCoords.documentId }
                : { kind: "overview" };
        }
        const effectiveTarget = getEffectiveTarget();
        onActiveTargetChanged?.(effectiveTarget, hasExplicitSelection, hasExplicitSelection ? activeSelection : null);
        broadcastEvent(sameTargetUrl
            ? { type: "refresh" }
            : { type: "target_updated", targetUrl: currentTarget.url });
        return effectiveTarget;
    }

    let origin = "http://127.0.0.1";
    let token = new CanvasAuthToken(tokenValue);
    let previewToken = new CanvasAuthToken();
    const cachedHtmlDocs = new Map();

    function buildHtmlPreviewPath(docId, doc) {
        const rev = String(doc?.base_sequence ?? doc?.baseSequence ?? doc?.updated_at ?? doc?.updatedAt ?? "");
        const params = new URLSearchParams({
            id: String(docId),
            preview_token: previewToken.value,
            ...(rev ? { rev } : {}),
        });
        return `/api/html-preview?${params.toString()}`;
    }

    function formatHtmlPreviewDocument(rawHtml) {
        const raw = String(rawHtml ?? "");
        const clean = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
        return `<!DOCTYPE html>${clean}`;
    }

    function syncSelectedTitleIfActive(requestTarget, docId, updatedTitle) {
        if (
            !updatedTitle ||
            currentTarget?.noodleUrl !== requestTarget?.noodleUrl ||
            !activeSelection ||
            activeSelection.id !== docId
        ) {
            return Promise.resolve();
        }
        activeSelection = { ...activeSelection, title: updatedTitle };
        hasExplicitSelection = true;
        return Promise.resolve(onActiveTargetChanged?.(buildActiveTarget(currentTarget, activeSelection), true, activeSelection));
    }

    const apiRoutes = [
        {
            match: (p) => p === "/api/noodle",
            methods: {
                GET: async () => {
                    const requestTarget = currentTarget;
                    try {
                        return {
                            status: 200,
                            payload: {
                                ...(await apiClient.fetchNoodleOverview(requestTarget)),
                                targetUrl: requestTarget.url,
                                noodleUrl: requestTarget.noodleUrl,
                                requestedDocumentId: extractTargetCoordinates(requestTarget).documentId ?? null,
                                activeSelection,
                            },
                        };
                    } catch (error) {
                        const status = error instanceof NoodleApiError ? error.status : 500;
                        const message = error instanceof NoodleApiError
                            ? error.message
                            : "Unexpected error while loading Noodle content.";
                        return {
                            status,
                            payload: {
                                error: message,
                                targetUrl: requestTarget?.url ?? "",
                                noodleUrl: requestTarget?.noodleUrl ?? "",
                            },
                        };
                    }
                },
            },
        },
        {
            match: (p) => p === "/api/presence",
            methods: {
                GET: async () => ({ status: 200, payload: await apiClient.fetchAgentParticipations(currentTarget) }),
            },
        },
        {
            match: (p) => p === "/api/doc",
            methods: {
                GET: async ({ searchParams }) => {
                    const rawId = searchParams.get("id");
                    if (!rawId) throw new NoodleApiError("Missing document id.", 400);
                    const safeDocId = validateIdSegment(rawId, "document ID");
                    const requestTarget = currentTarget;
                    const result = await apiClient.fetchDoc(requestTarget, safeDocId, searchParams.get("type") || "document");
                    if (result?.kind === "html") {
                        const doc = result.document ?? {};
                        const rev = String(doc.base_sequence ?? doc.baseSequence ?? doc.updated_at ?? doc.updatedAt ?? "");
                        if (currentTarget === requestTarget) {
                            cachedHtmlDocs.set(`${requestTarget?.noodleUrl ?? ""}:${safeDocId}`, { html: String(doc.html ?? ""), rev });
                        }
                        return { status: 200, payload: { ...result, previewUrl: buildHtmlPreviewPath(safeDocId, doc) } };
                    }
                    return { status: 200, payload: result };
                },
                PATCH: async ({ req }) => {
                    const requestTarget = currentTarget;
                    const body = await parseJsonRequestBody(req, { maxBytes: maxDocBodyBytes });
                    const rawDocId = body.documentId ?? body.document_id ?? body.id;
                    if (!rawDocId) throw new NoodleApiError("Missing document id.", 400);
                    const docId = validateDocumentUuid(rawDocId);
                    const result = await patchNoodleDoc(apiClient, requestTarget, docId, {
                        markdown: body.markdown,
                        operation: body.operation,
                        expectedBaseSequence: body.expectedBaseSequence ?? body.expected_base_sequence,
                        title: body.title,
                    });
                    if (body.title !== undefined && body.title !== null && !result.titleWarning) {
                        await syncSelectedTitleIfActive(requestTarget, docId, result.doc?.title ?? String(body.title).trim());
                    }
                    onNoodleMutated?.(requestTarget);
                    return { status: 200, payload: result };
                },
            },
        },
        {
            match: (p) => p === "/api/docs",
            methods: {
                POST: async ({ req }) => {
                    const requestTarget = currentTarget;
                    const body = await parseJsonRequestBody(req);
                    if (typeof apiClient?.createDoc !== "function") {
                        throw new NoodleApiError("Document creation is not supported by this API client.", 501);
                    }
                    assertExpectedTargetUrl(body.expectedTargetUrl ?? body.expected_target_url, requestTarget, currentTarget, "creating a page");
                    const created = await apiClient.createDoc(requestTarget, {
                        title: body.title ?? "Untitled",
                        type: body.type ?? "document",
                        parent_document_id: body.parent_document_id ?? body.parentDocumentId ?? null,
                        ...(body.markdown !== undefined ? { markdown: body.markdown } : {}),
                    });
                    onNoodleMutated?.(requestTarget);
                    return { status: 201, payload: { document: created, doc: created } };
                },
            },
        },
        {
            match: (p) => p === "/api/doc-metadata",
            methods: {
                PATCH: async ({ req }) => {
                    const requestTarget = currentTarget;
                    const body = await parseJsonRequestBody(req);
                    const titleFn = apiClient?.updateNoodleDocTitle ?? apiClient?.updateDocTitle;
                    if (typeof titleFn !== "function") {
                        throw new NoodleApiError("Title update is not supported by this API client.", 501);
                    }
                    assertExpectedTargetUrl(body.expectedTargetUrl ?? body.expected_target_url, requestTarget, currentTarget, "renaming this item");
                    const rawDocId = body.documentId ?? body.document_id ?? body.id;
                    if (!rawDocId) throw new NoodleApiError("Missing document id.", 400);
                    const safeDocId = validateIdSegment(rawDocId, "document ID");
                    const updated = await titleFn.call(apiClient, requestTarget, safeDocId, { title: body.title });
                    await syncSelectedTitleIfActive(
                        requestTarget,
                        safeDocId,
                        updated?.title ?? (typeof body.title === "string" ? body.title.trim() : ""),
                    );
                    onNoodleMutated?.(requestTarget);
                    return { status: 200, payload: { document: updated, doc: updated } };
                },
            },
        },
        {
            match: (p) => p === "/api/starred-docs" || p.startsWith("/api/starred-docs/"),
            methods: {
                PUT: ({ req, pathname, searchParams }) => handleStarMutation(req, pathname, searchParams, "PUT"),
                DELETE: ({ req, pathname, searchParams }) => handleStarMutation(req, pathname, searchParams, "DELETE"),
            },
        },
        {
            match: (p) => p === "/api/decision",
            methods: {
                GET: async ({ searchParams }) => {
                    const decisionId = searchParams.get("id");
                    if (!decisionId) throw new NoodleApiError("Missing decision id.", 400);
                    return { status: 200, payload: await apiClient.fetchDecision(currentTarget, decisionId) };
                },
            },
        },
        {
            match: (p) => p === "/api/status-update",
            methods: {
                GET: async ({ searchParams }) => {
                    const updateId = searchParams.get("id");
                    if (!updateId) throw new NoodleApiError("Missing status update id.", 400);
                    return { status: 200, payload: await apiClient.fetchStatusUpdate(currentTarget, updateId) };
                },
            },
        },
        {
            match: (p) => p === "/api/select",
            methods: {
                POST: async ({ req }) => {
                    const body = await parseJsonRequestBody(req);
                    const expectedTargetUrl = typeof body.targetUrl === "string" && body.targetUrl ? body.targetUrl : null;
                    const expectedNoodleUrl = typeof body.noodleUrl === "string" && body.noodleUrl ? body.noodleUrl : null;
                    if (
                        (expectedTargetUrl && currentTarget?.url && expectedTargetUrl !== currentTarget.url) ||
                        (expectedNoodleUrl && currentTarget?.noodleUrl && expectedNoodleUrl !== currentTarget.noodleUrl)
                    ) {
                        throw new NoodleApiError("Target changed before selection was applied.", 409);
                    }
                    const pushAttachment = typeof body.pushAttachment === "boolean" ? body.pushAttachment : undefined;
                    activeSelection = validateSelectionInput(body);
                    hasExplicitSelection = true;
                    const updatedTarget = buildActiveTarget(currentTarget, activeSelection);
                    await onActiveTargetChanged?.(
                        updatedTarget,
                        true,
                        activeSelection,
                        pushAttachment !== undefined ? { pushAttachment } : undefined,
                    );
                    return { status: 200, payload: { ok: true, target: updatedTarget } };
                },
            },
        },
    ];

    async function handleStarMutation(req, pathname, searchParams, method) {
        const requestTarget = currentTarget;
        const body = await parseJsonRequestBody(req, { required: false });
        assertExpectedTargetUrl(
            searchParams.get("expectedTargetUrl") ?? searchParams.get("expected_target_url") ?? body.expectedTargetUrl ?? body.expected_target_url,
            requestTarget,
            currentTarget,
            "updating starred pages",
        );
        const rawSegment = pathname.startsWith("/api/starred-docs/")
            ? pathname.slice("/api/starred-docs/".length)
            : (searchParams.get("id") ?? "");
        const safeDocId = parseValidatedSegment(rawSegment, { missingMessage: "Missing document id.", label: "document ID" });
        const starMethod = method === "PUT" ? apiClient?.starDoc : apiClient?.unstarDoc;
        if (typeof starMethod !== "function") {
            throw new NoodleApiError("Starred documents are not supported by this API client.", 501);
        }
        const result = await starMethod.call(apiClient, requestTarget, safeDocId);
        onNoodleMutated?.(requestTarget);
        return { status: 200, payload: result };
    }

    const server = createServer(async (req, res) => {
        try {
            if (!checkOrigin(req, origin)) {
                res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
                res.end("Forbidden");
                return;
            }

            const requestUrl = new URL(req.url ?? "/", origin);
            const { pathname, searchParams } = requestUrl;

            if (pathname === "/" || pathname === "/index.html") {
                if (req.method !== "GET" && req.method !== "HEAD") {
                    res.writeHead(405, { Allow: "GET, HEAD" });
                    res.end();
                    return;
                }
                const html = renderViewerHtml();
                res.writeHead(200, {
                    "Content-Type": "text/html; charset=utf-8",
                    "Content-Security-Policy": viewerDocumentCsp,
                    "Cache-Control": "no-store",
                    "X-Content-Type-Options": "nosniff",
                });
                if (req.method === "HEAD") {
                    res.end();
                } else {
                    res.end(html);
                }
                return;
            }

            if (pathname.startsWith("/assets/")) {
                const asset = staticAssets.get(pathname);
                if (!asset) {
                    res.writeHead(404, {
                        "Content-Type": "text/plain; charset=utf-8",
                        "Cache-Control": "no-store",
                        "X-Content-Type-Options": "nosniff",
                    });
                    res.end("Not found");
                    return;
                }
                if (req.method !== "GET" && req.method !== "HEAD") {
                    res.writeHead(405, {
                        Allow: "GET, HEAD",
                        "Cache-Control": "no-store",
                        "X-Content-Type-Options": "nosniff",
                    });
                    res.end();
                    return;
                }
                const body = await readFile(asset.url);
                res.writeHead(200, {
                    "Content-Type": asset.contentType,
                    "Cache-Control": "no-store",
                    "X-Content-Type-Options": "nosniff",
                });
                if (req.method === "HEAD") {
                    res.end();
                } else {
                    res.end(body);
                }
                return;
            }

            if (pathname.startsWith("/api/")) {
                if (!checkApiFetchSite(req)) {
                    writeJson(res, 403, { error: "Forbidden: cross-site API request rejected." });
                    return;
                }

                if (pathname === "/api/html-preview") {
                    if (req.method !== "GET" && req.method !== "HEAD") {
                        res.writeHead(405, {
                            Allow: "GET, HEAD",
                            "Content-Type": "text/plain; charset=utf-8",
                            "Cache-Control": "no-store",
                            "X-Content-Type-Options": "nosniff",
                        });
                        res.end(req.method === "HEAD" ? undefined : "Method not allowed.");
                        return;
                    }
                    const suppliedPreviewToken = searchParams.get("preview_token");
                    if (!previewToken.matches(suppliedPreviewToken)) {
                        res.writeHead(403, {
                            "Content-Type": "text/plain; charset=utf-8",
                            "Cache-Control": "no-store",
                            "X-Content-Type-Options": "nosniff",
                        });
                        res.end(req.method === "HEAD" ? undefined : "Forbidden: invalid or missing preview token.");
                        return;
                    }
                    const rawDocId = searchParams.get("id");
                    if (!rawDocId) {
                        res.writeHead(400, {
                            "Content-Type": "text/plain; charset=utf-8",
                            "Cache-Control": "no-store",
                            "X-Content-Type-Options": "nosniff",
                        });
                        res.end(req.method === "HEAD" ? undefined : "Missing document id.");
                        return;
                    }
                    const safeDocId = validateIdSegment(rawDocId, "document ID");
                    const requestedRev = searchParams.get("rev") ?? "";
                    const requestTarget = currentTarget;
                    const cacheKey = `${requestTarget?.noodleUrl ?? ""}:${safeDocId}`;
                    const cached = cachedHtmlDocs.get(cacheKey);
                    let rawHtml;
                    if (cached && (!requestedRev || cached.rev === requestedRev)) {
                        rawHtml = cached.html;
                    } else {
                        const result = await apiClient.fetchDoc(requestTarget, safeDocId, "html");
                        const doc = result?.document ?? {};
                        rawHtml = String(doc.html ?? "");
                        const fetchedRev = String(doc.base_sequence ?? doc.baseSequence ?? doc.updated_at ?? doc.updatedAt ?? "");
                        if (currentTarget === requestTarget) {
                            cachedHtmlDocs.set(cacheKey, { html: rawHtml, rev: fetchedRev });
                        }
                    }
                    const body = formatHtmlPreviewDocument(rawHtml);
                    res.writeHead(200, {
                        "Content-Type": "text/html; charset=utf-8",
                        "Content-Security-Policy": htmlPreviewCsp,
                        "Referrer-Policy": "no-referrer",
                        "Cache-Control": "no-store",
                        "X-Content-Type-Options": "nosniff",
                    });
                    if (req.method === "HEAD") {
                        res.end();
                    } else {
                        res.end(body);
                    }
                    return;
                }

                const bearerMatch = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "");
                const headerToken = req.headers[canvasTokenHeader] ?? bearerMatch?.[1];
                const suppliedToken = pathname === "/api/events"
                    ? (searchParams.get("token") ?? headerToken)
                    : headerToken;

                if (!token.matches(suppliedToken)) {
                    writeJson(res, 403, { error: "Forbidden: invalid or missing canvas token." });
                    return;
                }

                if (pathname === "/api/events") {
                    if (req.method !== "GET") {
                        writeJson(res, 405, { error: "Method not allowed." });
                        return;
                    }
                    res.writeHead(200, {
                        "Content-Type": "text/event-stream; charset=utf-8",
                        "Cache-Control": "no-cache, no-transform",
                        Connection: "keep-alive",
                    });
                    res.flushHeaders();
                    sseClients.add(res);
                    res.write(`data: ${JSON.stringify({ type: "connected", activeSelection })}\n\n`);
                    req.on("close", () => {
                        sseClients.delete(res);
                    });
                    return;
                }

                const matchedRoute = apiRoutes.find((route) => route.match(pathname));
                if (!matchedRoute) {
                    writeJson(res, 404, { error: "Not found." });
                    return;
                }
                const handler = matchedRoute.methods[req.method];
                if (!handler) {
                    writeJson(res, 405, { error: "Method not allowed." });
                    return;
                }
                const { status, payload } = await handler({ req, pathname, searchParams });
                writeJson(res, status, payload);
                return;
            }

            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Not found");
        } catch (error) {
            const status = error instanceof NoodleApiError ? error.status : 500;
            const message = error instanceof NoodleApiError
                ? error.message
                : "Unexpected error while loading Noodle content.";
            if (!res.headersSent) {
                writeJson(res, status, { error: message });
            } else {
                res.end();
            }
        }
    });

    const requestedPort = Number.isInteger(preferredPort) && preferredPort > 0 && preferredPort <= 65535
        ? preferredPort
        : 0;
    let didFallbackPort = false;
    if (requestedPort > 0) {
        try {
            await listenOnLoopback(server, requestedPort);
        } catch (error) {
            if (error && (error.code === "EADDRINUSE" || error.code === "EACCES")) {
                didFallbackPort = true;
                token = new CanvasAuthToken();
                await listenOnLoopback(server, 0);
            } else {
                throw error;
            }
        }
    } else {
        await listenOnLoopback(server, 0);
    }

    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    origin = `http://127.0.0.1:${port}`;
    const url = `${origin}/#token=${token.value}`;

    return {
        server,
        port,
        didFallbackPort,
        origin,
        token: token.value,
        url,
        getTargetUrl: () => currentTarget?.url,
        getEffectiveTarget,
        getActiveSelection: () => (hasExplicitSelection ? activeSelection : null),
        updateTarget,
        broadcastEvent,
        async close() {
            for (const client of sseClients) {
                try {
                    client.end();
                } catch {
                    // ignore
                }
            }
            sseClients.clear();
            server.closeIdleConnections?.();
            server.closeAllConnections?.();
            await new Promise((resolve) => server.close(() => resolve()));
        },
    };
}
