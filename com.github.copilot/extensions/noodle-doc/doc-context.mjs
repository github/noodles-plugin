const invalidUrlMessage = "Use a credential-free https://noodles.github.com/<owner>/<number> URL.";

export function resolveDocContext(value) {
    if (typeof value !== "string" || /[\t\r\n]/.test(value)) {
        throw new Error(invalidUrlMessage);
    }
    const rawLocation = value.split(/[?#]/, 1)[0];
    if (rawLocation.includes("\\") || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(rawLocation)) {
        throw new Error(invalidUrlMessage);
    }
    let url;
    try {
        url = new URL(value);
    } catch {
        throw new Error(invalidUrlMessage);
    }
    if (url.origin !== "https://noodles.github.com" || url.username || url.password) {
        throw new Error(invalidUrlMessage);
    }
    const match =
        /^\/([a-zA-Z0-9-]{1,39})\/([1-9]\d*)(?:\/documents\/([a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}))?(?:\/(?:issues|pulls))?\/?$/.exec(
            url.pathname,
        );
    if (!match || !Number.isSafeInteger(Number(match[2]))) {
        throw new Error("Use a https://noodles.github.com/<owner>/<number> URL, optionally followed by /documents/<Doc UUID>.");
    }
    const [, owner, number, documentId] = match;
    const noodleUrl = `https://noodles.github.com/${owner}/${number}`;
    const locator = {
        url: noodleUrl,
        ...(documentId ? { document_id: documentId } : {}),
    };
    return {
        url: documentId ? `${noodleUrl}/documents/${documentId}` : noodleUrl,
        noodleUrl,
        displayTitle: `${owner} / Noodle ${number}${documentId ? " / Doc" : ""}`,
        locator,
        readTool: documentId ? "noodle_get_doc" : "noodle_get",
        requiredToolInputProperties: ["url"],
        readArguments: locator,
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
