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

                if (pathname === "/api/noodle") {
                    if (req.method !== "GET") {
                        writeJson(res, 405, { error: "Method not allowed." });
                        return;
                    }
                    const overview = await apiClient.fetchNoodleOverview(currentTarget);
                    writeJson(res, 200, {
                        ...overview,
                        targetUrl: currentTarget.url,
                        noodleUrl: currentTarget.noodleUrl,
                        requestedDocumentId: extractTargetCoordinates(currentTarget).documentId ?? null,
                        activeSelection,
                    });
                    return;
                }

                if (pathname === "/api/presence") {
                    if (req.method !== "GET") {
                        writeJson(res, 405, { error: "Method not allowed." });
                        return;
                    }
                    const result = await apiClient.fetchAgentParticipations(currentTarget);
                    writeJson(res, 200, result);
                    return;
                }

                if (pathname === "/api/doc") {
                    if (req.method === "GET") {
                        const docId = searchParams.get("id");
                        const pageType = searchParams.get("type") || "document";
                        if (!docId) {
                            writeJson(res, 400, { error: "Missing document id." });
                            return;
                        }
                        const safeDocId = validateIdSegment(docId, "document ID");
                        const requestTarget = currentTarget;
                        const result = await apiClient.fetchDoc(requestTarget, safeDocId, pageType);
                        if (result?.kind === "html") {
                            const doc = result.document ?? {};
                            const rev = String(doc.base_sequence ?? doc.baseSequence ?? doc.updated_at ?? doc.updatedAt ?? "");
                            if (currentTarget === requestTarget) {
                                cachedHtmlDocs.set(`${requestTarget?.noodleUrl ?? ""}:${safeDocId}`, {
                                    html: String(doc.html ?? ""),
                                    rev,
                                });
                            }
                            writeJson(res, 200, {
                                ...result,
                                previewUrl: buildHtmlPreviewPath(safeDocId, doc),
                            });
                            return;
                        }
                        writeJson(res, 200, result);
                        return;
                    }
                    if (req.method === "PATCH") {
                        const requestTarget = currentTarget;
                        const contentType = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
                        if (contentType !== "application/json") {
                            writeJson(res, 415, { error: "Unsupported Media Type: expected application/json." });
                            return;
                        }
                        const body = await readJsonBody(req, maxDocBodyBytes);
                        const rawDocId = body.documentId ?? body.document_id ?? body.id;
                        if (!rawDocId) {
                            writeJson(res, 400, { error: "Missing document id." });
                            return;
                        }
                        const docId = validateDocumentUuid(rawDocId);
                        const result = await patchNoodleDoc(apiClient, requestTarget, docId, {
                            markdown: body.markdown,
                            operation: body.operation,
                            expectedBaseSequence: body.expectedBaseSequence ?? body.expected_base_sequence,
                            title: body.title,
                        });
                        if (body.title !== undefined && body.title !== null && !result.titleWarning) {
                            const updatedTitle = result.doc?.title ?? String(body.title).trim();
                            if (currentTarget?.noodleUrl === requestTarget?.noodleUrl && activeSelection && activeSelection.id === docId) {
                                activeSelection = {
                                    ...activeSelection,
                                    title: updatedTitle,
                                };
                                hasExplicitSelection = true;
                                const updatedTarget = buildActiveTarget(currentTarget, activeSelection);
                                await onActiveTargetChanged?.(updatedTarget, true, activeSelection);
                            }
                        }
                        onNoodleMutated?.(requestTarget);
                        writeJson(res, 200, result);
                        return;
                    }
                    writeJson(res, 405, { error: "Method not allowed." });
                    return;
                }

                if (pathname === "/api/docs") {
                    if (req.method !== "POST") {
                        writeJson(res, 405, { error: "Method not allowed." });
                        return;
                    }
                    const requestTarget = currentTarget;
                    const contentType = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
                    if (contentType !== "application/json") {
                        writeJson(res, 415, { error: "Unsupported Media Type: expected application/json." });
                        return;
                    }
                    if (typeof apiClient?.createDoc !== "function") {
                        writeJson(res, 501, { error: "Document creation is not supported by this API client." });
                        return;
                    }
                    const body = await readJsonBody(req);
                    const expectedTargetUrl = body.expectedTargetUrl ?? body.expected_target_url;
                    assertExpectedTargetUrl(expectedTargetUrl, requestTarget, currentTarget, "creating a page");
                    const created = await apiClient.createDoc(requestTarget, {
                        title: body.title ?? "Untitled",
                        type: body.type ?? "document",
                        parent_document_id: body.parent_document_id ?? body.parentDocumentId ?? null,
                        ...(body.markdown !== undefined ? { markdown: body.markdown } : {}),
                    });
                    onNoodleMutated?.(requestTarget);
                    writeJson(res, 201, { document: created, doc: created });
                    return;
                }

                if (pathname === "/api/doc-metadata") {
                    if (req.method !== "PATCH") {
                        writeJson(res, 405, { error: "Method not allowed." });
                        return;
                    }
                    const requestTarget = currentTarget;
                    const contentType = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
                    if (contentType !== "application/json") {
                        writeJson(res, 415, { error: "Unsupported Media Type: expected application/json." });
                        return;
                    }
                    const titleFn = apiClient?.updateNoodleDocTitle ?? apiClient?.updateDocTitle;
                    if (typeof titleFn !== "function") {
                        writeJson(res, 501, { error: "Title update is not supported by this API client." });
                        return;
                    }
                    const body = await readJsonBody(req);
                    assertExpectedTargetUrl(
                        body.expectedTargetUrl ?? body.expected_target_url,
                        requestTarget,
                        currentTarget,
                        "renaming this item",
                    );
                    const rawDocId = body.documentId ?? body.document_id ?? body.id;
                    if (!rawDocId) {
                        writeJson(res, 400, { error: "Missing document id." });
                        return;
                    }
                    const safeDocId = validateIdSegment(rawDocId, "document ID");
                    const updated = await titleFn.call(apiClient, requestTarget, safeDocId, {
                        title: body.title,
                    });
                    const updatedTitle = updated?.title ?? (typeof body.title === "string" ? body.title.trim() : "");
                    if (
                        updatedTitle &&
                        currentTarget?.noodleUrl === requestTarget?.noodleUrl &&
                        activeSelection &&
                        activeSelection.id === safeDocId
                    ) {
                        activeSelection = {
                            ...activeSelection,
                            title: updatedTitle,
                        };
                        hasExplicitSelection = true;
                        const updatedTarget = buildActiveTarget(currentTarget, activeSelection);
                        await onActiveTargetChanged?.(updatedTarget, true, activeSelection);
                    }
                    onNoodleMutated?.(requestTarget);
                    writeJson(res, 200, { document: updated, doc: updated });
                    return;
                }

                if (pathname === "/api/sections" || pathname.startsWith("/api/sections/")) {
                    if (req.method !== "PATCH" && req.method !== "DELETE") {
                        writeJson(res, 405, { error: "Method not allowed." });
                        return;
                    }
                    const requestTarget = currentTarget;
                    const rawSegment = pathname.startsWith("/api/sections/")
                        ? pathname.slice("/api/sections/".length)
                        : (searchParams.get("id") ?? "");
                    let decodedId = "";
                    try {
                        decodedId = decodeURIComponent(rawSegment);
                    } catch {
                        writeJson(res, 400, { error: "Invalid section ID." });
                        return;
                    }
                    if (!decodedId) {
                        writeJson(res, 400, { error: "Missing section id." });
                        return;
                    }
                    const safeSectionId = validateIdSegment(decodedId, "section ID");

                    if (req.method === "PATCH") {
                        const contentType = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
                        if (contentType !== "application/json") {
                            writeJson(res, 415, { error: "Unsupported Media Type: expected application/json." });
                            return;
                        }
                        if (typeof apiClient?.updateSection !== "function") {
                            writeJson(res, 501, { error: "Section updates are not supported by this API client." });
                            return;
                        }
                        const body = await readJsonBody(req);
                        assertExpectedTargetUrl(
                            body.expectedTargetUrl ?? body.expected_target_url,
                            requestTarget,
                            currentTarget,
                            "updating this section",
                        );
                        const patchPayload = {
                            ...(Object.hasOwn(body, "status") ? { status: body.status } : {}),
                            ...(Object.hasOwn(body, "color") ? { color: body.color } : {}),
                            ...(Object.hasOwn(body, "target_date") ? { target_date: body.target_date } : {}),
                        };
                        const section = await apiClient.updateSection(requestTarget, safeSectionId, patchPayload);
                        onNoodleMutated?.(requestTarget);
                        writeJson(res, 200, { section, document: section });
                        return;
                    }

                    const deleteContentType = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
                    const deleteBody = deleteContentType === "application/json" ? await readJsonBody(req) : {};
                    const expectedTargetUrl = searchParams.get("expectedTargetUrl") ??
                        searchParams.get("expected_target_url") ??
                        deleteBody.expectedTargetUrl ??
                        deleteBody.expected_target_url;
                    assertExpectedTargetUrl(expectedTargetUrl, requestTarget, currentTarget, "deleting this section");
                    if (typeof apiClient?.deleteSection !== "function") {
                        writeJson(res, 501, { error: "Section deletion is not supported by this API client." });
                        return;
                    }
                    const descendants = searchParams.get("descendants") ?? deleteBody.descendants;
                    await apiClient.deleteSection(requestTarget, safeSectionId, { descendants });
                    if (
                        currentTarget?.noodleUrl === requestTarget?.noodleUrl &&
                        activeSelection?.kind === "section" &&
                        activeSelection.id === safeSectionId
                    ) {
                        activeSelection = { kind: "overview" };
                        hasExplicitSelection = true;
                        const updatedTarget = buildActiveTarget(currentTarget, activeSelection);
                        await onActiveTargetChanged?.(updatedTarget, true, activeSelection);
                    }
                    onNoodleMutated?.(requestTarget);
                    writeJson(res, 200, { ok: true, deletedSectionId: safeSectionId, descendants });
                    return;
                }

                if (pathname === "/api/starred-docs" || pathname.startsWith("/api/starred-docs/")) {
                    if (req.method !== "PUT" && req.method !== "DELETE") {
                        writeJson(res, 405, { error: "Method not allowed." });
                        return;
                    }
                    const requestTarget = currentTarget;
                    const starContentType = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
                    const starBody = starContentType === "application/json" ? await readJsonBody(req) : {};
                    const starExpectedTargetUrl = searchParams.get("expectedTargetUrl") ??
                        searchParams.get("expected_target_url") ??
                        starBody.expectedTargetUrl ??
                        starBody.expected_target_url;
                    assertExpectedTargetUrl(
                        starExpectedTargetUrl,
                        requestTarget,
                        currentTarget,
                        "updating starred pages",
                    );
                    const rawSegment = pathname.startsWith("/api/starred-docs/")
                        ? pathname.slice("/api/starred-docs/".length)
                        : (searchParams.get("id") ?? "");
                    let decodedId = "";
                    try {
                        decodedId = decodeURIComponent(rawSegment);
                    } catch {
                        writeJson(res, 400, { error: "Invalid document ID." });
                        return;
                    }
                    if (!decodedId) {
                        writeJson(res, 400, { error: "Missing document id." });
                        return;
                    }
                    const safeDocId = validateIdSegment(decodedId, "document ID");
                    const starMethod = req.method === "PUT" ? apiClient?.starDoc : apiClient?.unstarDoc;
                    if (typeof starMethod !== "function") {
                        writeJson(res, 501, { error: "Starred documents are not supported by this API client." });
                        return;
                    }
                    const result = await starMethod.call(apiClient, requestTarget, safeDocId);
                    onNoodleMutated?.(requestTarget);
                    writeJson(res, 200, result);
                    return;
                }

                if (pathname === "/api/decision") {
                    if (req.method !== "GET") {
                        writeJson(res, 405, { error: "Method not allowed." });
                        return;
                    }
                    const decisionId = searchParams.get("id");
                    if (!decisionId) {
                        writeJson(res, 400, { error: "Missing decision id." });
                        return;
                    }
                    const result = await apiClient.fetchDecision(currentTarget, decisionId);
                    writeJson(res, 200, result);
                    return;
                }

                if (pathname === "/api/status-update") {
                    if (req.method !== "GET") {
                        writeJson(res, 405, { error: "Method not allowed." });
                        return;
                    }
                    const updateId = searchParams.get("id");
                    if (!updateId) {
                        writeJson(res, 400, { error: "Missing status update id." });
                        return;
                    }
                    const result = await apiClient.fetchStatusUpdate(currentTarget, updateId);
                    writeJson(res, 200, result);
                    return;
                }

                if (pathname === "/api/select") {
                    if (req.method !== "POST") {
                        writeJson(res, 405, { error: "Method not allowed." });
                        return;
                    }
                    const contentType = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
                    if (contentType !== "application/json") {
                        writeJson(res, 415, { error: "Unsupported Media Type: expected application/json." });
                        return;
                    }
                    const body = await readJsonBody(req);
                    const expectedTargetUrl = typeof body.targetUrl === "string" && body.targetUrl
                        ? body.targetUrl
                        : null;
                    const expectedNoodleUrl = typeof body.noodleUrl === "string" && body.noodleUrl
                        ? body.noodleUrl
                        : null;
                    if (
                        (expectedTargetUrl && currentTarget?.url && expectedTargetUrl !== currentTarget.url) ||
                        (expectedNoodleUrl && currentTarget?.noodleUrl && expectedNoodleUrl !== currentTarget.noodleUrl)
                    ) {
                        writeJson(res, 409, { error: "Target changed before selection was applied." });
                        return;
                    }
                    const pushAttachment = body.pushAttachment === true
                        ? true
                        : body.pushAttachment === false
                            ? false
                            : undefined;
                    activeSelection = validateSelectionInput(body);
                    hasExplicitSelection = true;
                    const updatedTarget = buildActiveTarget(currentTarget, activeSelection);
                    await onActiveTargetChanged?.(
                        updatedTarget,
                        true,
                        activeSelection,
                        pushAttachment !== undefined ? { pushAttachment } : undefined,
                    );
                    writeJson(res, 200, {
                        ok: true,
                        target: updatedTarget,
                    });
                    return;
                }

                writeJson(res, 404, { error: "Not found." });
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
