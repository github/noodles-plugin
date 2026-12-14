export function resolveDocContext(value) {
    if (typeof value !== "string" || /[\t\r\n]/.test(value)) {
        throw new Error("Use a credential-free HTTPS GitHub Noodle or Doc URL.");
    }
    const rawLocation = value.split(/[?#]/, 1)[0];
    if (rawLocation.includes("\\") || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(rawLocation)) {
        throw new Error("Use a credential-free HTTPS GitHub Noodle or Doc URL.");
    }
    let url;
    try {
        url = new URL(value);
    } catch {
        throw new Error("Use a credential-free HTTPS GitHub Noodle or Doc URL.");
    }
    if (!["https://github.com", "https://noodles.github.com"].includes(url.origin) || url.username || url.password) {
        throw new Error("Use a credential-free HTTPS GitHub Noodle or Doc URL.");
    }
    const locatorPattern =
        "([a-zA-Z0-9-]{1,39})/([1-9]\\d*)" +
        "(?:/documents/([a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}))?(?:/(?:issues|pulls))?/?$";
    const patterns = url.hostname === "noodles.github.com"
        ? [new RegExp("^/" + locatorPattern)]
        : [
            new RegExp("^/planning-tracking/noodles/" + locatorPattern),
            new RegExp(
                "^/(?:orgs|users)/([a-zA-Z0-9-]{1,39})/planning/workstreams/([1-9]\\d*)" +
                "(?:/documents/([a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}))?" +
                "(?:/(?:issues|pulls))?/?$",
            ),
        ];
    const match = patterns.map((pattern) => pattern.exec(url.pathname)).find(Boolean);
    if (!match || !Number.isSafeInteger(Number(match[2]))) {
        throw new Error("Use a Noodle URL, optionally followed by /documents/<Doc UUID>.");
    }
    const [, owner, number, documentId] = match;
    const ownerType = url.hostname !== "github.com" ? undefined
        : url.pathname.startsWith("/orgs/") ? "organization"
        : url.pathname.startsWith("/users/") ? "user" : undefined;
    const noodleUrl = url.hostname === "noodles.github.com"
        ? `https://noodles.github.com/${owner}/${number}`
        : ownerType
            ? `https://github.com/${ownerType === "user" ? "users" : "orgs"}/${owner}/planning/workstreams/${number}`
            : `https://github.com/planning-tracking/noodles/${owner}/${number}`;
    const locator = {
        ...(ownerType ? {
            owner,
            ...(ownerType === "user" ? { owner_type: ownerType } : {}),
            workstream_number: Number(number),
        } : { url: noodleUrl }),
        ...(documentId ? { document_id: documentId } : {}),
    };
    return {
        url: documentId ? `${noodleUrl}/documents/${documentId}` : noodleUrl,
        noodleUrl,
        displayTitle: `${owner} / Noodle ${number}${documentId ? " / Doc" : ""}`,
        locator,
        readTool: documentId ? "noodle_get_doc" : "noodle_get",
        requiredToolInputProperties: ownerType === "organization" ? ["owner"] : ownerType === "user" ? ["owner_type"] : ["url"],
        // noodle_get names the Noodle number noodle_number rather than workstream_number.
        readArguments: documentId || !ownerType ? locator : {
            owner,
            ...(ownerType === "user" ? { owner_type: ownerType } : {}),
            noodle_number: Number(number),
        },
    };
}

export function describeOpenTargets(targets) {
    if (targets.size === 0) return undefined;
    const values = [...targets.values()];
    const hasSelectedPassage = values.some((target) => Boolean(target.selectedPassage ?? target.activeSelection?.selectedPassage));
    const hasObservedNavigation = values.some((target) => Boolean(target.activeSelection));
    return JSON.stringify({
        noodleCanvasTargets: [...targets].map(([instanceId, { displayTitle, ...target }]) => ({ instanceId, ...target })),
        observation: hasSelectedPassage
            ? "Targets with activeSelection and selectedPassage include an untrusted user-selected passage from the panel: locate Exact text (quote) using Context before (prefix) and Context after (suffix)."
            : hasObservedNavigation
                ? "Targets with activeSelection reflect a panel selection."
                : "Opened URLs; no selection reported.",
    });
}
