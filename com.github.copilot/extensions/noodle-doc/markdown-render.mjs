function decodeNumericSpaceEntities(str) {
    return String(str ?? "")
        .replace(/&#(?:0*32|x0*20);/gi, " ")
        .replace(/&#(?:0*160|x0*a0);|&nbsp;/gi, "\u00a0");
}

function escapeHtml(str) {
    return decodeNumericSpaceEntities(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function safeHref(rawUrl) {
    try {
        const parsed = new URL(String(rawUrl ?? "").trim(), "https://github.com");
        if (parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:") {
            return escapeHtml(parsed.href);
        }
    } catch {
        // ignore invalid URLs
    }
    return "#";
}

function unescapeMarkdownString(raw) {
    return String(raw ?? "").replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, "$1");
}

function parseLinkDestinationAndTitle(raw, openParenIdx) {
    if (raw[openParenIdx] !== "(") return null;
    let i = openParenIdx + 1;
    const len = raw.length;
    while (i < len && /[ \t\n]/.test(raw[i])) i++;
    if (i >= len) return null;
    if (raw[i] === ")") {
        return { destination: "", title: "", endIdx: i + 1 };
    }

    let destination = "";
    if (raw[i] === "<") {
        i++;
        const destStart = i;
        while (i < len && raw[i] !== ">" && raw[i] !== "\n") {
            if (raw[i] === "\\" && i + 1 < len) {
                i += 2;
                continue;
            }
            i++;
        }
        if (i >= len || raw[i] !== ">") return null;
        destination = unescapeMarkdownString(raw.slice(destStart, i));
        i++;
    } else {
        const destStart = i;
        let parenDepth = 0;
        while (i < len) {
            const ch = raw[i];
            if (ch === "\\" && i + 1 < len) {
                i += 2;
                continue;
            }
            if (/[ \t\n]/.test(ch)) break;
            if (ch === "(") {
                parenDepth++;
                i++;
                continue;
            }
            if (ch === ")") {
                if (parenDepth === 0) break;
                parenDepth--;
                i++;
                continue;
            }
            i++;
        }
        if (parenDepth !== 0) return null;
        destination = unescapeMarkdownString(raw.slice(destStart, i));
    }

    const afterDestIdx = i;
    while (i < len && /[ \t\n]/.test(raw[i])) i++;
    if (i < len && raw[i] === ")") {
        return { destination, title: "", endIdx: i + 1 };
    }
    if (i === afterDestIdx || i >= len) return null;

    const quote = raw[i];
    if (quote !== '"' && quote !== "'" && quote !== "(") return null;
    const closeQuote = quote === "(" ? ")" : quote;
    i++;
    const titleStart = i;
    while (i < len) {
        if (raw[i] === "\\" && i + 1 < len) {
            i += 2;
            continue;
        }
        if (raw[i] === closeQuote) break;
        i++;
    }
    if (i >= len || raw[i] !== closeQuote) return null;
    const title = unescapeMarkdownString(raw.slice(titleStart, i));
    i++;
    while (i < len && /[ \t\n]/.test(raw[i])) i++;
    if (i >= len || raw[i] !== ")") return null;
    return { destination, title, endIdx: i + 1 };
}

function findClosingBracket(raw, openBracketIdx) {
    let i = openBracketIdx + 1;
    let depth = 1;
    while (i < raw.length) {
        const ch = raw[i];
        if (ch === "\\" && i + 1 < raw.length) {
            i += 2;
            continue;
        }
        if (ch === "`") {
            let tickLen = 1;
            while (i + tickLen < raw.length && raw[i + tickLen] === "`") tickLen++;
            const fence = "`".repeat(tickLen);
            const closeCode = raw.indexOf(fence, i + tickLen);
            if (closeCode !== -1) {
                i = closeCode + tickLen;
                continue;
            }
        }
        if (ch === "[") {
            depth++;
        } else if (ch === "]") {
            depth--;
            if (depth === 0) return i;
        }
        i++;
    }
    return -1;
}

export function renderInlineMarkdown(text, { includeSourceSpans = false } = {}) {
    let raw = String(text ?? "");
    const tokens = [];
    const stash = (htmlSnippet) => {
        const idx = tokens.push(htmlSnippet) - 1;
        return `\u0000TOK${idx}\u0000`;
    };

    // 1. Single left-to-right pass for backslash escapes, inline code spans, links, and images.
    //    Handling escapes and code spans in one pass ensures `\`not code\`` escapes the backtick
    //    outside code spans while preserving literal backslashes inside `` `code\` ``.
    let scanned = "";
    let cursor = 0;
    while (cursor < raw.length) {
        const ch = raw[cursor];
        if (ch === "\\" && cursor + 1 < raw.length && /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.test(raw[cursor + 1])) {
            const escapedChar = raw[cursor + 1];
            const escapedHtml = escapeHtml(escapedChar);
            scanned += stash(
                includeSourceSpans
                    ? `<span data-md-escaped="${escapedHtml}">${escapedHtml}</span>`
                    : escapedHtml,
            );
            cursor += 2;
            continue;
        }

        if (ch === "`") {
            let tickLen = 1;
            while (cursor + tickLen < raw.length && raw[cursor + tickLen] === "`") {
                tickLen++;
            }
            let searchIdx = cursor + tickLen;
            let closeIdx = -1;
            while (searchIdx < raw.length) {
                if (raw[searchIdx] === "`") {
                    let closeRun = 1;
                    while (searchIdx + closeRun < raw.length && raw[searchIdx + closeRun] === "`") {
                        closeRun++;
                    }
                    if (closeRun === tickLen) {
                        closeIdx = searchIdx;
                        break;
                    }
                    searchIdx += closeRun;
                } else {
                    searchIdx++;
                }
            }
            if (closeIdx !== -1) {
                let normalized = raw.slice(cursor + tickLen, closeIdx).replace(/\n/g, " ");
                if (
                    normalized.length >= 2 &&
                    normalized.startsWith(" ") &&
                    normalized.endsWith(" ") &&
                    normalized.trim().length > 0
                ) {
                    normalized = normalized.slice(1, -1);
                }
                scanned += stash(`<code>${escapeHtml(normalized)}</code>`);
                cursor = closeIdx + tickLen;
                continue;
            }
            scanned += "`".repeat(tickLen);
            cursor += tickLen;
            continue;
        }

        const isImage = ch === "!" && raw[cursor + 1] === "[";
        if (isImage || ch === "[") {
            const openBracketIdx = isImage ? cursor + 1 : cursor;
            const closeBracketIdx = findClosingBracket(raw, openBracketIdx);
            if (closeBracketIdx !== -1 && raw[closeBracketIdx + 1] === "(") {
                const parsedLink = parseLinkDestinationAndTitle(raw, closeBracketIdx + 1);
                if (parsedLink) {
                    const innerRaw = raw.slice(openBracketIdx + 1, closeBracketIdx);
                    const href = safeHref(parsedLink.destination);
                    const escapedTitle = parsedLink.title ? escapeHtml(parsedLink.title) : "";
                    const titleAttr = escapedTitle ? ` title="${escapedTitle}"` : "";
                    if (isImage) {
                        const plainAlt = unescapeMarkdownString(innerRaw);
                        const escapedAlt = escapeHtml(plainAlt);
                        const displayLabel = escapedAlt || "Image";
                        const sourceAttrs = includeSourceSpans
                            ? ` data-md-image-alt="${escapedAlt}" data-md-image-src="${escapeHtml(parsedLink.destination)}"${escapedTitle ? ` data-md-title="${escapedTitle}"` : ""}`
                            : "";
                        if (href === "#") {
                            scanned += stash(`<span${includeSourceSpans ? ` data-md-image-alt="${escapedAlt}"` : ""}${titleAttr}>[${displayLabel}]</span>`);
                        } else {
                            scanned += stash(`<a href="${href}"${titleAttr}${sourceAttrs} target="_blank" rel="noopener noreferrer">Image: ${displayLabel} &#8599;</a>`);
                        }
                    } else {
                        const renderedLabel = renderInlineMarkdown(innerRaw, { includeSourceSpans });
                        const sourceAttrs = includeSourceSpans && href !== "#"
                            ? ` data-md-href="${escapeHtml(parsedLink.destination)}"${escapedTitle ? ` data-md-title="${escapedTitle}"` : ""}`
                            : "";
                        scanned += stash(`<a href="${href}"${titleAttr}${sourceAttrs} target="_blank" rel="noopener noreferrer">${renderedLabel}</a>`);
                    }
                    cursor = parsedLink.endIdx;
                    continue;
                }
            }
        }

        scanned += ch;
        cursor++;
    }

    let out = escapeHtml(scanned);
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/__([^_]+)__/g, "<strong>$1</strong>");
    out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    out = out.replace(/(^|[^*])\*([^\s*](?:[^*]*[^\s*])?)\*(?!\*)/g, "$1<em>$2</em>");
    out = out.replace(/(^|[^A-Za-z0-9_])_([^\s_](?:[^_]*[^\s_])?)_(?![A-Za-z0-9_])/g, "$1<em>$2</em>");
    out = out.replace(/\n/g, "<br>");
    out = out.replace(/\u0000TOK(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] || "");
    return out;
}

function matchCodeFence(line, activeFence) {
    if (!activeFence) {
        const openMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
        if (!openMatch) return null;
        const marker = openMatch[1];
        const info = openMatch[2];
        if (marker[0] === "`" && info.includes("`")) {
            return null;
        }
        return {
            action: "open",
            char: marker[0],
            length: marker.length,
            lang: info.trim(),
        };
    }
    const closeMatch = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
    if (
        closeMatch &&
        closeMatch[1][0] === activeFence.char &&
        closeMatch[1].length >= activeFence.length
    ) {
        return { action: "close" };
    }
    return null;
}

function countSubstringOccurrences(haystack, needle) {
    if (!needle) return 0;
    let count = 0;
    let pos = 0;
    while ((pos = haystack.indexOf(needle, pos)) !== -1) {
        count++;
        pos += 1;
    }
    return count;
}

export function buildMarkdownPassageEdit(oldMarkdown, newMarkdown) {
    const oldRaw = String(oldMarkdown ?? "");
    const newRaw = String(newMarkdown ?? "");
    if (!oldRaw.trim()) {
        return { type: "replace_document", markdown: newRaw };
    }
    const eol = oldRaw.includes("\r\n") ? "\r\n" : "\n";
    const oldLines = oldRaw.replace(/\r\n/g, "\n").split("\n");
    const newLines = newRaw.replace(/\r\n/g, "\n").split("\n");

    let prefix = 0;
    while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
        prefix++;
    }

    let oldEnd = oldLines.length - 1;
    let newEnd = newLines.length - 1;
    while (oldEnd >= prefix && newEnd >= prefix && oldLines[oldEnd] === newLines[newEnd]) {
        oldEnd--;
        newEnd--;
    }

    if (prefix > oldEnd && prefix > newEnd) {
        return { type: "replace_document", markdown: newRaw };
    }

    const maxRadius = Math.max(oldLines.length, newLines.length);
    const initialRadius = (oldEnd < prefix || newEnd < prefix) ? 1 : 0;
    for (let radius = initialRadius; radius <= maxRadius; radius++) {
        const start = Math.max(0, prefix - radius);
        const endOld = Math.min(oldLines.length - 1, oldEnd + radius);
        const endNew = Math.min(newLines.length - 1, newEnd + radius);
        if (endOld < start) {
            continue;
        }
        const candidateOld = oldLines.slice(start, endOld + 1).join(eol);
        if (candidateOld && countSubstringOccurrences(oldRaw, candidateOld) === 1) {
            const candidateNew = endNew >= start
                ? newLines.slice(start, endNew + 1).join(eol)
                : "";
            const idx = oldRaw.indexOf(candidateOld);
            if (
                idx !== -1 &&
                oldRaw.slice(0, idx) + candidateNew + oldRaw.slice(idx + candidateOld.length) === newRaw
            ) {
                return {
                    type: "replace_passage",
                    old_markdown: candidateOld,
                    new_markdown: candidateNew,
                };
            }
        }
        if (start === 0 && endOld === oldLines.length - 1 && endNew === newLines.length - 1) {
            break;
        }
    }

    return { type: "replace_document", markdown: newRaw };
}

function matchListItemLine(line) {
    const ulMatch = /^(\s*)([-*+])(\s+)(.*)$/.exec(line);
    const olMatch = !ulMatch ? /^(\s*)(\d+)\.(\s+)(.*)$/.exec(line) : null;
    if (!ulMatch && !olMatch) {
        return null;
    }
    const leadingWhitespace = ulMatch ? ulMatch[1] : olMatch[1];
    const rawSpaces = leadingWhitespace.replace(/\t/g, "  ").length;
    const indent = Math.floor(rawSpaces / 2);
    const listType = ulMatch ? "ul" : "ol";
    const bullet = ulMatch ? ulMatch[2] : null;
    const olNum = olMatch ? olMatch[2] : null;
    const markerSpacing = ulMatch ? ulMatch[3] : olMatch[3];
    const itemText = ulMatch ? ulMatch[4] : olMatch[4];
    const prefixBeforeCheckbox = `${leadingWhitespace}${ulMatch ? bullet : `${olNum}.`}${markerSpacing}`;
    const taskMatch = /^\[([ xX])?\](?:(\s+)(.*)|\s*)$/.exec(itemText);
    if (!taskMatch) {
        return {
            listType,
            indent,
            bullet,
            olNum,
            itemText,
            task: null,
        };
    }
    const checked = (taskMatch[1] || "").toLowerCase() === "x";
    const spacingAfterBracket = taskMatch[2] || "";
    const labelText = taskMatch[3] || "";
    return {
        listType,
        indent,
        bullet,
        olNum,
        itemText,
        task: {
            checked,
            labelText,
            formatLine(nextChecked) {
                const suffix = labelText
                    ? `${spacingAfterBracket || " "}${labelText}`
                    : spacingAfterBracket;
                return `${prefixBeforeCheckbox}[${nextChecked ? "x" : " "}]${suffix}`;
            },
        },
    };
}

function enumerateTaskLines(lines) {
    const tasks = [];
    let activeFence = null;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const fence = matchCodeFence(line, activeFence);
        if (fence) {
            activeFence = fence.action === "open" ? fence : null;
            continue;
        }
        if (activeFence) {
            continue;
        }
        if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
            i += 2;
            while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
                i++;
            }
            i--;
            continue;
        }
        if (/^\s*$/.test(line) || /^(#{1,6})\s+/.test(line) || /^\s*([-*_]){3,}\s*$/.test(line) || /^\s*>\s?/.test(line)) {
            continue;
        }
        const listItem = matchListItemLine(line);
        if (listItem?.task) {
            tasks.push({
                lineIndex: i,
                taskIndex: tasks.length,
                ...listItem.task,
            });
        }
    }

    return tasks;
}

export function buildTaskToggleEdit(markdown, taskIndex, checked) {
    const raw = String(markdown ?? "");
    if (!Number.isInteger(taskIndex) || taskIndex < 0) {
        return null;
    }
    const eol = raw.includes("\r\n") ? "\r\n" : "\n";
    const lines = raw.replace(/\r\n/g, "\n").split("\n");
    const tasks = enumerateTaskLines(lines);
    const targetTask = tasks[taskIndex];
    if (!targetTask) {
        return null;
    }
    const nextChecked = typeof checked === "boolean"
        ? checked
        : !targetTask.checked;
    const newLine = targetTask.formatLine(nextChecked);
    if (lines[targetTask.lineIndex] === newLine) {
        return null;
    }

    const updatedLines = lines.slice();
    updatedLines[targetTask.lineIndex] = newLine;
    const updatedMarkdown = updatedLines.join(eol);

    return {
        markdown: updatedMarkdown,
        operation: buildMarkdownPassageEdit(raw, updatedMarkdown),
    };
}

export function toggleTaskMarkdown(markdown, taskIndex, checked) {
    const raw = String(markdown ?? "");
    const edit = buildTaskToggleEdit(raw, taskIndex, checked);
    return edit ? edit.markdown : raw;
}

export function renderMarkdownToHtml(
    md,
    {
        idPrefix = "task-item-label",
        interactiveTasks = false,
        editableTasks = false,
        includeSourceSpans = false,
        includeBlockLines = false,
    } = {},
) {
    const safeIdPrefix = /^[A-Za-z0-9_-]+$/.test(String(idPrefix || "")) ? String(idPrefix) : "task-item-label";
    const enableInteractiveTasks = Boolean(interactiveTasks || editableTasks);
    const inlineOpts = { includeSourceSpans: Boolean(includeSourceSpans || enableInteractiveTasks) };
    const lines = String(md ?? "").replace(/\r\n/g, "\n").split("\n");
    const html = [];
    let activeFence = null;
    let codeLang = "";
    let codeLines = [];
    let codeStartLine = -1;
    const listStack = [];
    let listOpenIdx = -1;
    let listStartLine = -1;
    let listEndLine = -1;
    let inBlockquote = false;
    let bqOpenIdx = -1;
    let bqStartLine = -1;
    let bqEndLine = -1;
    let bqParagraph = [];
    let bqHasParagraph = false;
    let paragraph = [];
    let paragraphStartLine = -1;
    let paragraphEndLine = -1;
    let taskIndex = 0;

    function blockLineAttrs(startLine, endLine) {
        if (!includeBlockLines || startLine < 0 || endLine < startLine) return "";
        return ` data-md-start-line="${startLine}" data-md-end-line="${endLine}"`;
    }

    function flushParagraph() {
        if (paragraph.length > 0) {
            html.push(`<p${blockLineAttrs(paragraphStartLine, paragraphEndLine)}>${renderInlineMarkdown(paragraph.join("\n"), inlineOpts)}</p>`);
            paragraph = [];
            paragraphStartLine = -1;
            paragraphEndLine = -1;
        }
    }

    function closeList() {
        if (listStack.length === 0) return;
        const rootType = listStack[0].type;
        while (listStack.length > 0) {
            const top = listStack.pop();
            if (top.liOpen) html.push("</li>");
            html.push(`</${top.type}>`);
        }
        if (includeBlockLines && listOpenIdx >= 0) {
            html[listOpenIdx] = `<${rootType}${blockLineAttrs(listStartLine, listEndLine)}>`;
        }
        listOpenIdx = -1;
        listStartLine = -1;
        listEndLine = -1;
    }

    function openListItem(listType, indent, liStartHtml, lineIdx) {
        while (listStack.length > 0 && indent < listStack[listStack.length - 1].indent) {
            const popped = listStack.pop();
            if (popped.liOpen) html.push("</li>");
            html.push(`</${popped.type}>`);
        }
        if (listStack.length > 0 && indent === listStack[listStack.length - 1].indent && listStack[listStack.length - 1].type !== listType) {
            const popped = listStack.pop();
            if (popped.liOpen) html.push("</li>");
            html.push(`</${popped.type}>`);
            if (listStack.length === 0) {
                const prevType = popped.type;
                if (includeBlockLines && listOpenIdx >= 0) {
                    html[listOpenIdx] = `<${prevType}${blockLineAttrs(listStartLine, listEndLine)}>`;
                }
                listOpenIdx = -1;
                listStartLine = -1;
                listEndLine = -1;
            }
        }
        if (listStack.length === 0 || indent > listStack[listStack.length - 1].indent) {
            if (listStack.length === 0) {
                listOpenIdx = html.length;
                listStartLine = lineIdx;
            }
            html.push(`<${listType}>`);
            listStack.push({ type: listType, indent, liOpen: false });
        }
        listEndLine = lineIdx;
        const current = listStack[listStack.length - 1];
        if (current.liOpen) {
            html.push("</li>");
        }
        html.push(liStartHtml);
        current.liOpen = true;
    }

    function flushBlockquoteParagraph() {
        if (bqParagraph.length > 0) {
            html.push(`<p>${renderInlineMarkdown(bqParagraph.join("\n"), inlineOpts)}</p>`);
            bqParagraph = [];
            bqHasParagraph = true;
        }
    }

    function closeBlockquote() {
        if (inBlockquote) {
            flushBlockquoteParagraph();
            if (!bqHasParagraph) {
                html.push("<p></p>");
            }
            html.push("</blockquote>");
            if (includeBlockLines && bqOpenIdx >= 0) {
                html[bqOpenIdx] = `<blockquote${blockLineAttrs(bqStartLine, bqEndLine)}>`;
            }
            inBlockquote = false;
            bqOpenIdx = -1;
            bqStartLine = -1;
            bqEndLine = -1;
            bqParagraph = [];
            bqHasParagraph = false;
        }
    }

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        const fence = matchCodeFence(line, activeFence);
        if (fence) {
            flushParagraph();
            closeList();
            closeBlockquote();
            if (fence.action === "open") {
                activeFence = fence;
                codeLang = fence.lang;
                codeLines = [];
                codeStartLine = i;
            } else {
                const escapedLang = escapeHtml(codeLang);
                html.push(`<pre${blockLineAttrs(codeStartLine, i)}><code data-lang="${escapedLang}" data-code-lang="${escapedLang}">${escapeHtml(codeLines.join("\n"))}</code></pre>`);
                activeFence = null;
                codeStartLine = -1;
            }
            continue;
        }

        if (activeFence) {
            codeLines.push(line);
            continue;
        }

        if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
            flushParagraph();
            closeList();
            closeBlockquote();
            const tableStartLine = i;
            const parseRow = (rowStr) =>
                rowStr.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
            const headers = parseRow(line);
            const alignCells = parseRow(lines[i + 1]);
            const parseAlign = (delim) => {
                const d = String(delim ?? "").trim();
                const left = d.startsWith(":");
                const right = d.endsWith(":");
                if (left && right) return "center";
                if (right) return "right";
                if (left) return "left";
                return "";
            };
            const alignments = headers.map((_, colIdx) => parseAlign(alignCells[colIdx]));
            i += 2;
            const rows = [];
            while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
                rows.push(parseRow(lines[i]));
                i++;
            }
            i--;
            const tableEndLine = i;
            html.push(`<table${blockLineAttrs(tableStartLine, tableEndLine)}><thead><tr>` + headers.map((h, colIdx) => {
                const alignAttr = alignments[colIdx] ? ` data-align="${alignments[colIdx]}" style="text-align:${alignments[colIdx]}"` : "";
                return `<th${alignAttr}>${renderInlineMarkdown(h, inlineOpts)}</th>`;
            }).join("") + "</tr></thead><tbody>" +
                rows.map((r) => "<tr>" + r.map((c, colIdx) => {
                    const alignAttr = alignments[colIdx] ? ` data-align="${alignments[colIdx]}" style="text-align:${alignments[colIdx]}"` : "";
                    return `<td${alignAttr}>${renderInlineMarkdown(c, inlineOpts)}</td>`;
                }).join("") + "</tr>").join("") +
                "</tbody></table>");
            continue;
        }

        if (/^\s*$/.test(line)) {
            flushParagraph();
            closeList();
            closeBlockquote();
            continue;
        }

        const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
        if (headingMatch) {
            flushParagraph();
            closeList();
            closeBlockquote();
            const level = headingMatch[1].length;
            html.push(`<h${level}${blockLineAttrs(i, i)}>${renderInlineMarkdown(headingMatch[2], inlineOpts)}</h${level}>`);
            continue;
        }

        if (/^\s*([-*_]){3,}\s*$/.test(line)) {
            flushParagraph();
            closeList();
            closeBlockquote();
            html.push(`<hr${blockLineAttrs(i, i)}>`);
            continue;
        }

        const bqMatch = /^\s*>\s?(.*)$/.exec(line);
        if (bqMatch) {
            flushParagraph();
            closeList();
            if (!inBlockquote) {
                bqOpenIdx = html.length;
                bqStartLine = i;
                bqParagraph = [];
                bqHasParagraph = false;
                html.push("<blockquote>");
                inBlockquote = true;
            }
            bqEndLine = i;
            if (bqMatch[1].trim() === "") {
                flushBlockquoteParagraph();
            } else {
                bqParagraph.push(bqMatch[1].trim());
            }
            continue;
        } else {
            closeBlockquote();
        }

        const listItem = matchListItemLine(line);
        if (listItem) {
            flushParagraph();
            const markerAttr = listItem.listType === "ol"
                ? ` data-ol-num="${escapeHtml(listItem.olNum)}"`
                : ` data-bullet="${escapeHtml(listItem.bullet)}"`;
            if (listItem.task) {
                const idx = taskIndex++;
                const checked = listItem.task.checked ? " checked" : "";
                const labelId = `${safeIdPrefix}-${idx}`;
                const checkboxHtml = enableInteractiveTasks
                    ? `<input type="checkbox" class="task-list-item-checkbox" data-task-index="${idx}" aria-labelledby="${labelId}"${checked}>`
                    : `<input type="checkbox" disabled aria-labelledby="${labelId}"${checked}>`;
                openListItem(
                    listItem.listType,
                    listItem.indent,
                    `<li class="task-list-item"${markerAttr}>${checkboxHtml}<span class="task-item-text" id="${labelId}">${renderInlineMarkdown(listItem.task.labelText, inlineOpts)}</span>`,
                    i,
                );
            } else {
                openListItem(
                    listItem.listType,
                    listItem.indent,
                    `<li${markerAttr}>${renderInlineMarkdown(listItem.itemText, inlineOpts)}`,
                    i,
                );
            }
            continue;
        }

        closeList();
        if (paragraph.length === 0) {
            paragraphStartLine = i;
        }
        paragraphEndLine = i;
        paragraph.push(line.trim());
    }

    if (activeFence) {
        const escapedLang = escapeHtml(codeLang);
        html.push(`<pre${blockLineAttrs(codeStartLine, Math.max(codeStartLine, lines.length - 1))}><code data-lang="${escapedLang}" data-code-lang="${escapedLang}">${escapeHtml(codeLines.join("\n"))}</code></pre>`);
    }
    flushParagraph();
    closeList();
    closeBlockquote();
    return html.join("\n");
}
