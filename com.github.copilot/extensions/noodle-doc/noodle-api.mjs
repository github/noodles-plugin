import { resolveDocContext } from "./doc-context.mjs";
import { missingGitHubAuthMessage } from "./github-auth.mjs";

const githubApiVersion = "2026-03-10";
const defaultApiBaseUrl = "https://api.github.com";
const validSegmentPattern = /^[a-zA-Z0-9._-]{1,128}$/;
const uuidPattern = /^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$/;
const supportedPageTypes = new Set(["document", "html", "corkboard", "doodle"]);
const supportedFetchDocTypes = new Set(["document", "section", "html", "corkboard", "doodle"]);
const supportedCreateDocTypes = new Set(["document", "section", "corkboard", "html"]);
export const maxSelectedPassageQuoteChars = 4000;
export const maxSelectedPassageAffixChars = 120;

function isDoodle(type) {
    return type === "corkboard" || type === "doodle";
}

function withDisplayTitle(doc, type) {
    return isDoodle(type) && doc?.title === "Untitled corkboard"
        ? { ...doc, title: "Untitled doodle" }
        : doc;
}

export class NoodleApiError extends Error {
    constructor(message, status = 500, { authRequired = status === 401 || status === 403 } = {}) {
        super(message);
        this.status = status;
        this.authRequired = Boolean(authRequired);
    }
}

export function extractTargetCoordinates(target) {
    const rawUrl = target?.noodleUrl ?? target?.locator?.url;
    let parsed;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new NoodleApiError("Invalid Noodle target coordinates.", 400);
    }
    const match = parsed.origin === "https://noodles.github.com" && !parsed.username && !parsed.password
        ? /^\/([a-zA-Z0-9-]{1,39})\/([1-9]\d*)\/?$/.exec(parsed.pathname)
        : null;
    if (!match || !Number.isSafeInteger(Number(match[2]))) {
        throw new NoodleApiError("Invalid Noodle target coordinates.", 400);
    }
    return {
        owner: match[1],
        number: Number(match[2]),
        documentId: typeof target?.locator?.document_id === "string" ? target.locator.document_id : undefined,
    };
}

export function validateIdSegment(value, label) {
    if (typeof value !== "string" || !validSegmentPattern.test(value) || value === "." || value === "..") {
        throw new NoodleApiError(`Invalid ${label}.`, 400);
    }
    return value;
}

export function validateDocumentUuid(value, label = "document ID") {
    if (typeof value !== "string" || !uuidPattern.test(value)) {
        throw new NoodleApiError(`Invalid ${label}.`, 400);
    }
    return value;
}

export function validateMarkdownEditOperation(operation) {
    if (!operation || typeof operation !== "object") {
        throw new NoodleApiError("Invalid markdown edit operation.", 400);
    }
    if (operation.type === "replace_document") {
        if (typeof operation.markdown !== "string") {
            throw new NoodleApiError("replace_document requires a markdown string.", 400);
        }
        return {
            type: "replace_document",
            markdown: operation.markdown,
        };
    }
    if (operation.type === "replace_passage") {
        if (typeof operation.old_markdown !== "string" || !operation.old_markdown || typeof operation.new_markdown !== "string") {
            throw new NoodleApiError("replace_passage requires a non-empty old_markdown and a new_markdown string.", 400);
        }
        return {
            type: "replace_passage",
            old_markdown: operation.old_markdown,
            new_markdown: operation.new_markdown,
        };
    }
    throw new NoodleApiError("Unsupported markdown edit operation.", 400);
}

function normalizeExpectedBaseSequence(rawBaseSequence, { required = false } = {}) {
    if (rawBaseSequence === undefined || rawBaseSequence === null || rawBaseSequence === "") {
        if (required) {
            throw new NoodleApiError("Missing expected_base_sequence.", 400);
        }
        return undefined;
    }
    if (typeof rawBaseSequence === "number") {
        if (!Number.isFinite(rawBaseSequence) || !Number.isInteger(rawBaseSequence) || rawBaseSequence < 0) {
            throw new NoodleApiError("Invalid expected_base_sequence.", 400);
        }
        return String(rawBaseSequence);
    }
    if (typeof rawBaseSequence === "string") {
        const trimmed = rawBaseSequence.trim();
        if (!/^\d+$/.test(trimmed)) {
            throw new NoodleApiError("Invalid expected_base_sequence.", 400);
        }
        return trimmed;
    }
    throw new NoodleApiError("Invalid expected_base_sequence.", 400);
}

export function validateSelectedPassage(raw) {
    if (raw === undefined || raw === null) {
        return undefined;
    }
    if (typeof raw !== "object" || Array.isArray(raw)) {
        throw new NoodleApiError("Invalid selected passage.", 400);
    }
    if (typeof raw.quote !== "string") {
        throw new NoodleApiError("Selected passage quote must be a non-empty string.", 400);
    }
    const quote = raw.quote.replace(/\r\n/g, "\n");
    if (!quote.trim() || quote.length > maxSelectedPassageQuoteChars) {
        throw new NoodleApiError("Invalid selected passage quote.", 400);
    }
    const rawPrefix = raw.prefix === undefined || raw.prefix === null ? "" : raw.prefix;
    const rawSuffix = raw.suffix === undefined || raw.suffix === null ? "" : raw.suffix;
    if (typeof rawPrefix !== "string" || typeof rawSuffix !== "string") {
        throw new NoodleApiError("Invalid selected passage context.", 400);
    }
    const prefix = rawPrefix.replace(/\r\n/g, "\n");
    const suffix = rawSuffix.replace(/\r\n/g, "\n");
    if (prefix.length > maxSelectedPassageAffixChars || suffix.length > maxSelectedPassageAffixChars) {
        throw new NoodleApiError("Selected passage context exceeded maximum length.", 400);
    }
    return { quote, prefix, suffix };
}

export function validateSelectionInput(body) {
    if (
        !body ||
        typeof body !== "object" ||
        !["overview", "doc", "section", "decision", "decisions", "updates", "status_update"].includes(body.kind)
    ) {
        throw new NoodleApiError("Invalid selection kind.", 400);
    }
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const selectedPassage = validateSelectedPassage(body.selectedPassage ?? body.selected_passage);
    if (body.kind === "overview") {
        const rawOverviewId = body.id ?? body.overview_document_id;
        if (
            rawOverviewId !== undefined &&
            rawOverviewId !== null &&
            rawOverviewId !== "" &&
            (typeof rawOverviewId !== "string" || !uuidPattern.test(rawOverviewId))
        ) {
            throw new NoodleApiError("Invalid overview document ID.", 400);
        }
        return {
            kind: "overview",
            ...(typeof rawOverviewId === "string" && rawOverviewId ? { id: rawOverviewId } : {}),
            ...(title ? { title } : {}),
            ...(selectedPassage ? { selectedPassage } : {}),
        };
    }
    if (body.kind === "decisions" || body.kind === "updates") {
        if (selectedPassage) {
            throw new NoodleApiError("Selected passage is not supported on list views.", 400);
        }
        return {
            kind: body.kind,
            ...(title ? { title } : {}),
        };
    }
    if (body.kind === "section") {
        const sectionId = validateIdSegment(body.id ?? body.section_id ?? body.document_id, "section ID");
        return {
            kind: "section",
            id: sectionId,
            ...(title ? { title } : {}),
            ...(selectedPassage ? { selectedPassage } : {}),
        };
    }
    if (body.kind === "doc") {
        const rawDocId = body.id ?? body.document_id;
        if (typeof rawDocId !== "string" || !uuidPattern.test(rawDocId)) {
            throw new NoodleApiError("Invalid document ID.", 400);
        }
        const rawPageType = body.pageType ?? body.page_type;
        const pageType = rawPageType === undefined ? "document" : rawPageType;
        if (typeof pageType !== "string" || !supportedPageTypes.has(pageType)) {
            throw new NoodleApiError("Unsupported page type.", 400);
        }
        return {
            kind: "doc",
            id: rawDocId,
            pageType,
            ...(title ? { title } : {}),
            ...(selectedPassage ? { selectedPassage } : {}),
        };
    }
    if (body.kind === "status_update") {
        const statusUpdateId = validateIdSegment(body.id ?? body.status_update_id, "status update ID");
        return {
            kind: "status_update",
            id: statusUpdateId,
            ...(title ? { title } : {}),
            ...(selectedPassage ? { selectedPassage } : {}),
        };
    }
    const decisionId = validateIdSegment(body.id ?? body.decision_id, "decision ID");
    return {
        kind: "decision",
        id: decisionId,
        ...(title ? { title } : {}),
        ...(selectedPassage ? { selectedPassage } : {}),
    };
}

function workstreamBasePath(owner, number, ownerType) {
    const prefix = ownerType === "user" ? "users" : "orgs";
    return `/${prefix}/${encodeURIComponent(owner)}/workstreams/${encodeURIComponent(String(number))}`;
}

function parseScopeHeader(raw) {
    if (typeof raw !== "string") return new Set();
    return new Set(
        raw
            .split(",")
            .map((scope) => scope.trim().toLowerCase())
            .filter(Boolean),
    );
}

function detectMissingNoodlesScope({ response, method = "GET" } = {}) {
    const rawScopes = response?.headers?.get?.("x-oauth-scopes");
    if (typeof rawScopes !== "string") return null;
    const scopes = parseScopeHeader(rawScopes);
    if (scopes.size === 0) return null;

    const acceptedScopes = parseScopeHeader(response?.headers?.get?.("x-accepted-oauth-scopes"));
    const isReadMethod = method === "GET" || method === "HEAD";
    const requiresWriteScope = !isReadMethod || (acceptedScopes.has("write:noodles") && !acceptedScopes.has("read:noodles"));
    const hasWriteScope = scopes.has("write:noodles");
    const hasReadScope = hasWriteScope || scopes.has("read:noodles");
    if (!hasReadScope) return "missing_noodles";
    if (requiresWriteScope && !hasWriteScope) return "missing_write";
    return null;
}

function isRateLimitedResponse(response) {
    const remaining = response?.headers?.get?.("x-ratelimit-remaining");
    if (typeof remaining === "string" && remaining.trim() === "0") return true;
    const retryAfter = response?.headers?.get?.("retry-after");
    return typeof retryAfter === "string" && retryAfter.trim().length > 0;
}

function formatSsoSuffix(response) {
    const ssoHeader = response?.headers?.get?.("x-github-sso");
    return typeof ssoHeader === "string" && /^required\b/i.test(ssoHeader.trim())
        ? " Complete SAML SSO at https://noodles.github.com."
        : "";
}

function classifyForbiddenError(operation, details = {}) {
    if (isRateLimitedResponse(details.response)) {
        return new NoodleApiError(
            `GitHub rate limit exceeded while trying to ${operation}. Wait a moment and retry.`,
            403,
            { authRequired: false },
        );
    }
    const ssoSuffix = formatSsoSuffix(details.response);
    const missingScope = detectMissingNoodlesScope(details);
    if (missingScope === "missing_noodles") {
        return new NoodleApiError(
            `GitHub denied access to ${operation}: token is missing write:noodles. Update authorization in Settings > Accounts, or run gh auth refresh --hostname github.com --scopes write:noodles.${ssoSuffix}`,
            403,
        );
    }
    if (missingScope === "missing_write") {
        return new NoodleApiError(
            `GitHub denied access to ${operation}: write:noodles is required (token only has read:noodles). Update authorization in Settings > Accounts, or run gh auth refresh --hostname github.com --scopes write:noodles.${ssoSuffix}`,
            403,
        );
    }
    if (ssoSuffix) {
        return new NoodleApiError(
            `GitHub denied access to ${operation}: complete organization SAML SSO at https://noodles.github.com and reload.`,
            403,
        );
    }
    return new NoodleApiError(
        `GitHub denied access to ${operation}. Check Noodle access, SAML SSO at https://noodles.github.com, and write:noodles scope.`,
        403,
    );
}

function classifyNotFoundError(operation, details = {}) {
    const missingScope = detectMissingNoodlesScope(details);
    if (!missingScope) {
        return new NoodleApiError(`Could not find the requested resource to ${operation}.`, 404);
    }
    const ssoSuffix = formatSsoSuffix(details.response);
    if (missingScope === "missing_noodles") {
        return new NoodleApiError(
            `Could not ${operation}: token is missing write:noodles (GitHub returns 404 without checking whether this Noodle exists). Update authorization in Settings > Accounts, or run gh auth refresh --hostname github.com --scopes write:noodles.${ssoSuffix}`,
            404,
            { authRequired: true },
        );
    }
    return new NoodleApiError(
        `Could not ${operation}: write:noodles is required (token only has read:noodles). Update authorization in Settings > Accounts, or run gh auth refresh --hostname github.com --scopes write:noodles.${ssoSuffix}`,
        404,
        { authRequired: true },
    );
}

function classifyStatusError(operation, status, details) {
    switch (status) {
        case 401:
            return new NoodleApiError(
                `GitHub rejected the credential while trying to ${operation}. Update authorization in Settings > Accounts, or refresh GH_TOKEN or gh auth with write:noodles.`,
                401,
            );
        case 403:
            return classifyForbiddenError(operation, details);
        case 404:
            return classifyNotFoundError(operation, details);
        case 409:
            return new NoodleApiError("This document was updated elsewhere. Reload before saving your changes.", 409);
        case 422:
            return new NoodleApiError(`GitHub could not process the request to ${operation}. The target content or revision is invalid.`, 422);
        case 429:
            return new NoodleApiError(
                `GitHub rate limit exceeded while trying to ${operation}. Wait a moment and retry.`,
                429,
                { authRequired: false },
            );
        default:
            return new NoodleApiError(`GitHub returned status ${status} while trying to ${operation}.`, status);
    }
}

const runtimeFetchBodyLimitBytes = 64 * 1024 * 1024;

// Prefer the host runtime's shared network stack (used by Copilot App itself) over Node's fetch.
export function createRuntimeFetch(getRuntimeFetch, fallbackFetch = globalThis.fetch) {
    return async (url, init = {}) => {
        const runtimeFetch = getRuntimeFetch?.();
        if (typeof runtimeFetch?.create !== "function" || typeof runtimeFetch?.send !== "function") {
            return fallbackFetch(url, init);
        }
        let requestId;
        try {
            ({ requestId } = await runtimeFetch.create());
        } catch {
            // Older runtimes lack the fetch RPC; nothing has been sent yet.
            return fallbackFetch(url, init);
        }
        try {
            const result = await runtimeFetch.send({
                requestId,
                url,
                method: init.method ?? "GET",
                responseMode: "text",
                redirect: init.redirect ?? "follow",
                headers: Object.entries(init.headers ?? {}).map(([name, value]) => ({ name, value: String(value) })),
                ...(init.body !== undefined ? { body: Buffer.from(String(init.body), "utf8").toString("base64") } : {}),
                bodyLimitBytes: runtimeFetchBodyLimitBytes,
            });
            const headers = new Headers();
            for (const { name, value } of result.headers ?? []) headers.append(name, value);
            const bodyText = result.bodyText ?? "";
            return {
                status: result.status,
                ok: result.status >= 200 && result.status < 300,
                headers,
                json: async () => JSON.parse(bodyText),
                text: async () => bodyText,
            };
        } finally {
            void Promise.resolve(runtimeFetch.cancel?.({ requestId })).catch(() => {});
        }
    };
}

export function createNoodleApiClient({
    authResolver,
    fetchImpl = globalThis.fetch,
    apiBaseUrl = defaultApiBaseUrl,
}) {
    const resolvedOwnerTypes = new Map();
    const etagCache = new Map();

    async function requestJson(
        path,
        operation,
        { method = "GET", body, retryAuth = true, clearAuthCacheOnScopeOrForbidden = true } = {},
    ) {
        let token;
        try {
            token = await authResolver.resolveToken();
        } catch (error) {
            throw new NoodleApiError(
                error instanceof Error && error.message
                    ? error.message
                    : missingGitHubAuthMessage,
                401,
            );
        }
        const url = new URL(path, apiBaseUrl).toString();
        const isGet = method === "GET";
        const cached = isGet ? etagCache.get(url) : undefined;
        let response;
        try {
            response = await fetchImpl(url, {
                method,
                redirect: "manual",
                headers: {
                    Accept: "application/vnd.github+json",
                    Authorization: `Bearer ${token}`,
                    "X-GitHub-Api-Version": githubApiVersion,
                    "User-Agent": "github-noodles-canvas",
                    ...(cached?.etag ? { "If-None-Match": cached.etag } : {}),
                    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
                },
                ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            });
        } catch {
            throw new NoodleApiError(`Network error while trying to ${operation}.`, 502);
        }

        if (isGet && response.status === 304 && cached) {
            return cached.data;
        }

        if (response.status === 401 && retryAuth && typeof authResolver.clearCache === "function") {
            authResolver.clearCache();
            return requestJson(path, operation, { method, body, retryAuth: false, clearAuthCacheOnScopeOrForbidden });
        }

        if (!response.ok) {
            const statusError = classifyStatusError(operation, response.status, { response, method });
            if (
                clearAuthCacheOnScopeOrForbidden &&
                response.status !== 401 &&
                statusError.authRequired &&
                typeof authResolver.clearCache === "function"
            ) {
                authResolver.clearCache();
            }
            throw statusError;
        }

        if (!isGet) {
            etagCache.clear();
        }

        if (response.status === 204) {
            return {};
        }

        try {
            const data = await response.json();
            const etag = isGet ? response.headers?.get?.("etag") : undefined;
            if (etag) {
                etagCache.set(url, { etag, data });
            }
            return data;
        } catch {
            throw new NoodleApiError(`Invalid JSON response from GitHub while trying to ${operation}.`, 502);
        }
    }

    async function resolveOwnerType(owner) {
        const key = owner.toLowerCase();
        if (resolvedOwnerTypes.has(key)) {
            return resolvedOwnerTypes.get(key);
        }
        try {
            const account = await requestJson(`/users/${encodeURIComponent(owner)}`, "resolve Noodle owner");
            const type = String(account?.type ?? "").toLowerCase() === "user" ? "user" : "organization";
            resolvedOwnerTypes.set(key, type);
            return type;
        } catch (error) {
            if (error instanceof NoodleApiError && (error.status === 401 || error.status === 403 || error.status === 429)) {
                throw error;
            }
            return "organization";
        }
    }

    async function requestWorkstreamJson(target, subPath, operation, options) {
        const coords = extractTargetCoordinates(target);
        let ownerType = await resolveOwnerType(coords.owner);
        let basePath = workstreamBasePath(coords.owner, coords.number, ownerType);
        try {
            const data = await requestJson(`${basePath}${subPath}`, operation, options);
            return { coords, ownerType, basePath, data };
        } catch (error) {
            if (error instanceof NoodleApiError && error.status === 404 && !error.authRequired) {
                const fallbackType = ownerType === "organization" ? "user" : "organization";
                const fallbackBasePath = workstreamBasePath(coords.owner, coords.number, fallbackType);
                const data = await requestJson(`${fallbackBasePath}${subPath}`, operation, options);
                ownerType = fallbackType;
                basePath = fallbackBasePath;
                resolvedOwnerTypes.set(coords.owner.toLowerCase(), ownerType);
                return { coords, ownerType, basePath, data };
            }
            throw error;
        }
    }

    async function requestOptionalCollection(path, operation, { allowForbidden = false, allowTransientFailure = false, envelopeKey } = {}) {
        try {
            const data = await requestJson(path, operation, { clearAuthCacheOnScopeOrForbidden: !allowForbidden });
            if (Array.isArray(data)) return data;
            if (envelopeKey && Array.isArray(data?.[envelopeKey])) return data[envelopeKey];
            if (Array.isArray(data?.participations)) return data.participations;
            if (Array.isArray(data?.status_updates)) return data.status_updates;
            if (Array.isArray(data?.sub_decisions)) return data.sub_decisions;
            if (Array.isArray(data?.entries)) return data.entries;
            return [];
        } catch (error) {
            if (error instanceof NoodleApiError && error.status === 401) {
                throw error;
            }
            if (
                error instanceof NoodleApiError &&
                ((error.status === 404 && (!error.authRequired || allowForbidden)) ||
                    (allowForbidden && error.status === 403 && error.authRequired))
            ) {
                return [];
            }
            if (allowTransientFailure) {
                return null;
            }
            throw error;
        }
    }

    return {
        async fetchNoodleOverview(target) {
            const { coords, ownerType, basePath, data: noodle } = await requestWorkstreamJson(
                target,
                "",
                "read Noodle metadata",
            );

            const [docs, decisions, statusUpdates, agentParticipations, starredDocs] = await Promise.all([
                requestOptionalCollection(`${basePath}/docs`, "list Noodle Docs"),
                requestOptionalCollection(`${basePath}/decisions`, "list Noodle decisions"),
                requestOptionalCollection(`${basePath}/status-updates`, "list Noodle status updates", {
                    allowForbidden: true,
                    allowTransientFailure: true,
                    envelopeKey: "status_updates",
                }),
                requestOptionalCollection(`${basePath}/agent-participations`, "list Noodle agent participations", {
                    allowForbidden: true,
                    allowTransientFailure: true,
                    envelopeKey: "participations",
                }),
                requestOptionalCollection(`${basePath}/starred-docs`, "list Noodle starred Docs", {
                    allowForbidden: true,
                    allowTransientFailure: true,
                    envelopeKey: "starred_document_ids",
                }),
            ]);

            const starredDocumentIds = starredDocs === null
                ? null
                : Array.isArray(starredDocs)
                    ? starredDocs.filter((id) => typeof id === "string" && id)
                    : [];

            return {
                owner: coords.owner,
                number: coords.number,
                ownerType,
                noodle: {
                    id: noodle?.id ?? "",
                    number: noodle?.number ?? coords.number,
                    title: noodle?.title ?? `${coords.owner} / Noodle ${coords.number}`,
                    description: noodle?.description ?? null,
                    overview_document_id: noodle?.overview_document_id ?? null,
                    html_url: `https://noodles.github.com/${coords.owner}/${coords.number}`,
                    updated_at: noodle?.updated_at ?? null,
                    owner: noodle?.owner ? { login: noodle.owner.login } : { login: coords.owner },
                },
                docs: docs.map((doc) => withDisplayTitle(doc, doc?.type)),
                decisions,
                statusUpdates,
                agentParticipations,
                starred_document_ids: starredDocumentIds,
            };
        },

        async fetchDoc(target, documentId, pageType = "document") {
            const safeDocId = validateIdSegment(documentId, "document ID");
            if (!supportedFetchDocTypes.has(pageType)) {
                throw new NoodleApiError("Unsupported page type.", 400);
            }
            const encodedDocId = encodeURIComponent(safeDocId);

            if (pageType === "html") {
                const { data: doc } = await requestWorkstreamJson(target, `/docs/${encodedDocId}/html`, "read HTML Doc");
                return { kind: "html", document: doc };
            }
            if (isDoodle(pageType)) {
                const { data: doodle } = await requestWorkstreamJson(target, `/docs/${encodedDocId}/corkboard`, "read Doodle");
                return { kind: "doodle", document: withDisplayTitle(doodle, pageType) };
            }
            const { data: doc } = await requestWorkstreamJson(target, `/docs/${encodedDocId}`, "read Noodle Doc");
            return { kind: pageType === "section" ? "section" : "document", document: doc };
        },

        async createDoc(target, options = {}) {
            const rawTitle = options?.title === undefined ? "Untitled" : options.title;
            const trimmedTitle = typeof rawTitle === "string" ? rawTitle.trim() : "";
            if (!trimmedTitle || trimmedTitle.length > 255) {
                throw new NoodleApiError("Document title must be between 1 and 255 characters.", 400);
            }
            const docType = options?.type === undefined ? "document" : options.type;
            if (typeof docType !== "string" || !supportedCreateDocTypes.has(docType)) {
                throw new NoodleApiError("Unsupported document type.", 400);
            }
            const rawParent = options?.parent_document_id ?? options?.parentDocumentId ?? null;
            const parentDocumentId = rawParent === null || rawParent === ""
                ? null
                : validateIdSegment(rawParent, "parent document ID");
            const payload = {
                title: trimmedTitle,
                type: docType,
                parent_document_id: parentDocumentId,
                ...(typeof options?.markdown === "string" ? { markdown: options.markdown } : {}),
            };
            const { data } = await requestWorkstreamJson(
                target,
                "/docs",
                "create Noodle Doc",
                { method: "POST", body: payload },
            );
            return withDisplayTitle(data, data?.type || docType);
        },

        async starDoc(target, documentId) {
            const safeDocId = validateIdSegment(documentId, "document ID");
            const encodedDocId = encodeURIComponent(safeDocId);
            const { data } = await requestWorkstreamJson(
                target,
                `/docs/${encodedDocId}/star`,
                "star Noodle Doc",
                { method: "PUT" },
            );
            return {
                starred_document_ids: Array.isArray(data?.starred_document_ids)
                    ? data.starred_document_ids.filter((id) => typeof id === "string" && id)
                    : [],
            };
        },

        async unstarDoc(target, documentId) {
            const safeDocId = validateIdSegment(documentId, "document ID");
            const encodedDocId = encodeURIComponent(safeDocId);
            const { data } = await requestWorkstreamJson(
                target,
                `/docs/${encodedDocId}/star`,
                "unstar Noodle Doc",
                { method: "DELETE" },
            );
            return {
                starred_document_ids: Array.isArray(data?.starred_document_ids)
                    ? data.starred_document_ids.filter((id) => typeof id === "string" && id)
                    : [],
            };
        },

        async fetchDecision(target, decisionId) {
            const safeDecisionId = validateIdSegment(decisionId, "decision ID");
            const encodedId = encodeURIComponent(safeDecisionId);
            const { basePath, data: decision } = await requestWorkstreamJson(
                target,
                `/decisions/${encodedId}`,
                "read Noodle decision",
            );
            const rawEntries = await requestOptionalCollection(
                `${basePath}/decisions/${encodedId}/sub-decisions?has_markdown=true`,
                "list Noodle decision entries",
                { allowForbidden: true, allowTransientFailure: true, envelopeKey: "sub_decisions" },
            );
            const entries = rawEntries === null ? null : (Array.isArray(rawEntries) ? rawEntries : []);
            return {
                kind: "decision",
                decision,
                entries,
                sub_decisions: entries,
            };
        },

        async fetchStatusUpdate(target, statusUpdateId) {
            const safeId = validateIdSegment(statusUpdateId, "status update ID");
            const encodedId = encodeURIComponent(safeId);
            const { data: statusUpdate } = await requestWorkstreamJson(target, `/status-updates/${encodedId}`, "read Noodle status update");
            return { kind: "status_update", statusUpdate };
        },

        async fetchAgentParticipations(target) {
            const coords = extractTargetCoordinates(target);
            const ownerType = await resolveOwnerType(coords.owner);
            const basePath = workstreamBasePath(coords.owner, coords.number, ownerType);
            const agentParticipations = await requestOptionalCollection(
                `${basePath}/agent-participations`,
                "list Noodle agent participations",
                { allowForbidden: true, envelopeKey: "participations" },
            );
            return { agentParticipations };
        },

        async replaceNoodleDocMarkdown(target, documentId, markdownOrOptions = {}, maybeExpectedBaseSequence = undefined) {
            const safeDocId = validateDocumentUuid(documentId);
            const options = typeof markdownOrOptions === "string"
                ? { markdown: markdownOrOptions, expectedBaseSequence: maybeExpectedBaseSequence }
                : (markdownOrOptions ?? {});
            const normalizedOperation = options.operation !== undefined && options.operation !== null
                ? validateMarkdownEditOperation(options.operation)
                : validateMarkdownEditOperation({ type: "replace_document", markdown: options.markdown });
            const expectedBaseSequence = normalizeExpectedBaseSequence(
                options.expectedBaseSequence ?? options.expected_base_sequence,
                { required: true },
            );
            const encodedDocId = encodeURIComponent(safeDocId);
            const body = {
                operation: normalizedOperation,
                ...(expectedBaseSequence !== undefined ? { expected_base_sequence: expectedBaseSequence } : {}),
            };
            const { data } = await requestWorkstreamJson(
                target,
                `/docs/${encodedDocId}/markdown`,
                "update Noodle Doc markdown",
                { method: "PATCH", body },
            );
            return data;
        },

        async editDocMarkdown(target, documentId, options = {}) {
            return this.replaceNoodleDocMarkdown(target, documentId, options);
        },

        async updateNoodleDocTitle(target, documentId, titleOrOptions = {}) {
            const safeDocId = validateIdSegment(documentId, "document ID");
            const rawTitle = typeof titleOrOptions === "string" ? titleOrOptions : titleOrOptions?.title;
            const trimmedTitle = typeof rawTitle === "string" ? rawTitle.trim() : "";
            if (!trimmedTitle) {
                throw new NoodleApiError("Document title must be a non-empty string.", 400);
            }
            if (trimmedTitle.length > 255) {
                throw new NoodleApiError("Document title must be between 1 and 255 characters.", 400);
            }
            const encodedDocId = encodeURIComponent(safeDocId);
            const { data } = await requestWorkstreamJson(
                target,
                `/docs/${encodedDocId}`,
                "update Noodle Doc title",
                { method: "PATCH", body: { title: trimmedTitle } },
            );
            return data;
        },

        async updateDocTitle(target, documentId, titleOrOptions = {}) {
            return this.updateNoodleDocTitle(target, documentId, titleOrOptions);
        },

        async patchNoodleDoc(target, documentId, options = {}) {
            return executePatchNoodleDoc(this, target, documentId, options);
        },
    };
}

function isApiClientLike(candidate) {
    return Boolean(
        candidate &&
        typeof candidate === "object" &&
        !candidate.noodleUrl &&
        !candidate.locator &&
        (typeof candidate.replaceNoodleDocMarkdown === "function" ||
            typeof candidate.editDocMarkdown === "function" ||
            typeof candidate.updateNoodleDocTitle === "function" ||
            typeof candidate.updateDocTitle === "function" ||
            typeof candidate.patchNoodleDoc === "function" ||
            typeof candidate.fetchDoc === "function"),
    );
}

export async function replaceNoodleDocMarkdown(clientOrTarget, ...rest) {
    if (isApiClientLike(clientOrTarget)) {
        const [target, documentId, markdownOrOptions, maybeExpectedBaseSequence] = rest;
        const fn = clientOrTarget.replaceNoodleDocMarkdown ?? clientOrTarget.editDocMarkdown;
        return fn.call(clientOrTarget, target, documentId, markdownOrOptions, maybeExpectedBaseSequence);
    }
    const [documentId, docIdOrOptions, maybeExpectedBaseSequence] = rest;
    const options = typeof docIdOrOptions === "object" && docIdOrOptions !== null
        ? docIdOrOptions
        : { markdown: docIdOrOptions, expectedBaseSequence: maybeExpectedBaseSequence };
    const client = options.apiClient ?? createNoodleApiClient({
        authResolver: options.authResolver,
        fetchImpl: options.fetchImpl,
        apiBaseUrl: options.apiBaseUrl,
    });
    return client.replaceNoodleDocMarkdown(clientOrTarget, documentId, options);
}

export async function updateNoodleDocTitle(clientOrTarget, ...rest) {
    if (isApiClientLike(clientOrTarget)) {
        const [target, documentId, titleOrOptions] = rest;
        const fn = clientOrTarget.updateNoodleDocTitle ?? clientOrTarget.updateDocTitle;
        return fn.call(clientOrTarget, target, documentId, titleOrOptions);
    }
    const [documentId, docIdOrTitle, maybeOptions = {}] = rest;
    const options = typeof docIdOrTitle === "object" && docIdOrTitle !== null
        ? docIdOrTitle
        : { ...maybeOptions, title: docIdOrTitle };
    const client = options.apiClient ?? createNoodleApiClient({
        authResolver: options.authResolver,
        fetchImpl: options.fetchImpl,
        apiBaseUrl: options.apiBaseUrl,
    });
    return client.updateNoodleDocTitle(clientOrTarget, documentId, options);
}

async function executePatchNoodleDoc(apiClient, target, documentId, options = {}) {
    const safeDocId = validateDocumentUuid(documentId);
    const hasOperation = options?.operation !== undefined && options?.operation !== null;
    const hasMarkdown = options?.markdown !== undefined && options?.markdown !== null;
    const hasTitle = options?.title !== undefined && options?.title !== null;
    if (!hasOperation && !hasMarkdown && !hasTitle) {
        throw new NoodleApiError("Provide markdown or title to update.", 400);
    }

    const normalizedOperation = hasOperation
        ? validateMarkdownEditOperation(options.operation)
        : hasMarkdown
            ? validateMarkdownEditOperation({ type: "replace_document", markdown: options.markdown })
            : null;
    const expectedBaseSequence = normalizedOperation
        ? normalizeExpectedBaseSequence(options?.expectedBaseSequence ?? options?.expected_base_sequence, { required: true })
        : undefined;
    const trimmedTitle = hasTitle && typeof options.title === "string" ? options.title.trim() : "";
    if (hasTitle && !trimmedTitle) {
        throw new NoodleApiError("Document title must be a non-empty string.", 400);
    }

    let doc = null;
    if (normalizedOperation) {
        const replaceFn = apiClient?.replaceNoodleDocMarkdown ?? apiClient?.editDocMarkdown;
        if (typeof replaceFn !== "function") {
            throw new NoodleApiError("Markdown update is not supported by this API client.", 500);
        }
        doc = await replaceFn.call(apiClient, target, safeDocId, {
            operation: normalizedOperation,
            markdown: normalizedOperation.type === "replace_document" ? normalizedOperation.markdown : undefined,
            expectedBaseSequence,
        });
    }

    let titleWarning = null;
    if (hasTitle) {
        const titleFn = apiClient?.updateNoodleDocTitle ?? apiClient?.updateDocTitle;
        try {
            if (typeof titleFn !== "function") {
                throw new NoodleApiError("Title update is not supported by this API client.", 500);
            }
            const titledDoc = await titleFn.call(apiClient, target, safeDocId, { title: trimmedTitle });
            doc = doc
                ? { ...doc, ...(titledDoc && typeof titledDoc === "object" ? titledDoc : {}), title: titledDoc?.title ?? trimmedTitle }
                : titledDoc;
        } catch (error) {
            if (!doc) {
                throw error;
            }
            titleWarning = error instanceof Error && error.message
                ? error.message
                : "Markdown was saved, but updating the document title failed.";
        }
    }

    return {
        kind: "document",
        doc,
        document: doc,
        titleWarning,
    };
}

export async function patchNoodleDoc(clientOrTarget, targetOrDocId, docIdOrOptions, maybeOptions) {
    if (isApiClientLike(clientOrTarget)) {
        if (typeof clientOrTarget.patchNoodleDoc === "function") {
            return clientOrTarget.patchNoodleDoc(targetOrDocId, docIdOrOptions, maybeOptions);
        }
        return executePatchNoodleDoc(clientOrTarget, targetOrDocId, docIdOrOptions, maybeOptions);
    }
    const options = docIdOrOptions ?? {};
    const client = options.apiClient ?? createNoodleApiClient({
        authResolver: options.authResolver,
        fetchImpl: options.fetchImpl,
        apiBaseUrl: options.apiBaseUrl,
    });
    return executePatchNoodleDoc(client, clientOrTarget, targetOrDocId, options);
}

function docReadToolForPageType(pageType) {
    if (pageType === "html") return "noodle_get_doc_html";
    if (isDoodle(pageType)) return "noodle_get_doodle";
    return "noodle_get_doc";
}

function withSelectedPassage(target, selection) {
    const rawPassage = selection?.selectedPassage ?? selection?.selected_passage;
    if (!rawPassage || typeof rawPassage !== "object" || typeof rawPassage.quote !== "string" || !rawPassage.quote.trim()) {
        return target;
    }
    const selectedPassage = {
        quote: rawPassage.quote,
        prefix: typeof rawPassage.prefix === "string" ? rawPassage.prefix : "",
        suffix: typeof rawPassage.suffix === "string" ? rawPassage.suffix : "",
    };
    return {
        ...target,
        ...(target.activeSelection ? {
            activeSelection: {
                ...target.activeSelection,
                selectedPassage,
            },
        } : {}),
        selectedPassage,
    };
}

export function buildActiveTarget(initialTarget, selection) {
    if (!selection || typeof selection !== "object") {
        return initialTarget;
    }
    const baseUrl = initialTarget.noodleUrl;
    if (selection.kind === "doc" && typeof selection.id === "string") {
        const updated = resolveDocContext(`${baseUrl}/documents/${selection.id}`);
        const pageType = supportedPageTypes.has(selection.pageType) ? selection.pageType : "document";
        updated.readTool = docReadToolForPageType(pageType);
        const title = typeof selection.title === "string" ? selection.title.trim() : "";
        if (title) {
            updated.displayTitle = `${updated.displayTitle.replace(/ \/ Doc$/, "")} / ${title}`;
        }
        updated.activeSelection = {
            kind: "doc",
            document_id: selection.id,
            page_type: pageType,
            ...(title ? { title } : {}),
        };
        return withSelectedPassage(updated, selection);
    }
    if (selection.kind === "section" && typeof selection.id === "string") {
        const title = typeof selection.title === "string" ? selection.title.trim() : "";
        if (uuidPattern.test(selection.id)) {
            const updated = resolveDocContext(`${baseUrl}/documents/${selection.id}`);
            updated.readTool = "noodle_get_doc";
            if (title) {
                updated.displayTitle = `${updated.displayTitle.replace(/ \/ Doc$/, "")} / ${title}`;
            }
            updated.activeSelection = {
                kind: "section",
                section_id: selection.id,
                document_id: selection.id,
                ...(title ? { title } : {}),
            };
            return withSelectedPassage(updated, selection);
        }
        const updated = resolveDocContext(baseUrl);
        const coords = extractTargetCoordinates(initialTarget);
        const sectionLocator = {
            url: baseUrl,
            document_id: selection.id,
        };
        return withSelectedPassage({
            ...updated,
            displayTitle: `${coords.owner} / Noodle ${coords.number} / ${title || "Section"}`,
            locator: sectionLocator,
            readTool: "noodle_get_doc",
            readArguments: sectionLocator,
            activeSelection: {
                kind: "section",
                section_id: selection.id,
                document_id: selection.id,
                ...(title ? { title } : {}),
            },
        }, selection);
    }
    if (selection.kind === "overview") {
        const updated = resolveDocContext(baseUrl);
        const title = typeof selection.title === "string" ? selection.title.trim() : "";
        updated.activeSelection = {
            kind: "overview",
            ...(typeof selection.id === "string" && selection.id ? { overview_document_id: selection.id } : {}),
            ...(title ? { title } : {}),
        };
        return withSelectedPassage(updated, selection);
    }
    if (selection.kind === "decisions") {
        const updated = resolveDocContext(baseUrl);
        const coords = extractTargetCoordinates(initialTarget);
        return {
            ...updated,
            displayTitle: `${coords.owner} / Noodle ${coords.number} / Decisions`,
            readTool: "noodle_list_decisions",
            readArguments: { ...updated.locator },
            activeSelection: { kind: "decisions" },
        };
    }
    if (selection.kind === "updates") {
        const updated = resolveDocContext(baseUrl);
        const coords = extractTargetCoordinates(initialTarget);
        return {
            ...updated,
            displayTitle: `${coords.owner} / Noodle ${coords.number} / Updates`,
            readTool: null,
            requiredToolInputProperties: [],
            readArguments: null,
            activeSelection: { kind: "updates" },
        };
    }
    if (selection.kind === "status_update" && typeof selection.id === "string") {
        const updated = resolveDocContext(baseUrl);
        const coords = extractTargetCoordinates(initialTarget);
        const title = typeof selection.title === "string" ? selection.title.trim() : "";
        return withSelectedPassage({
            ...updated,
            displayTitle: `${coords.owner} / Noodle ${coords.number} / Update${title ? `: ${title}` : ""}`,
            readTool: null,
            requiredToolInputProperties: [],
            readArguments: null,
            activeSelection: {
                kind: "status_update",
                status_update_id: selection.id,
                ...(title ? { title } : {}),
            },
        }, selection);
    }
    if (selection.kind === "decision" && typeof selection.id === "string") {
        const updated = resolveDocContext(baseUrl);
        const coords = extractTargetCoordinates(initialTarget);
        const title = typeof selection.title === "string" ? selection.title.trim() : "";
        const decisionLocator = {
            url: baseUrl,
            decision_id: selection.id,
        };
        return withSelectedPassage({
            ...updated,
            displayTitle: `${coords.owner} / Noodle ${coords.number} / Decision${title ? `: ${title}` : ""}`,
            locator: decisionLocator,
            readTool: "noodle_get_decision",
            readArguments: decisionLocator,
            activeSelection: {
                kind: "decision",
                decision_id: selection.id,
                ...(title ? { title } : {}),
            },
        }, selection);
    }
    return initialTarget;
}
