function escapeHtml(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function unescapeHtml(str) {
    return String(str ?? "")
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&gt;/g, ">")
        .replace(/&lt;/g, "<")
        .replace(/&nbsp;/g, " ")
        .replace(/&#8599;/g, "\u2197")
        .replace(/&amp;/g, "&");
}

export function sanitizeLinkUrl(rawUrl) {
    try {
        const parsed = new URL(String(rawUrl ?? "").trim(), "https://github.com");
        if (parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:") {
            return parsed.href;
        }
    } catch {
        // ignore invalid URLs
    }
    return null;
}

export function encodeMarkdownDestination(rawUrl) {
    return String(rawUrl ?? "").trim()
        .replace(/\s+/g, (spaces) => encodeURIComponent(spaces))
        .replace(/\(/g, "%28")
        .replace(/\)/g, "%29");
}

function chooseInlineCodeDelimiter(codeText) {
    const matches = String(codeText ?? "").match(/`+/g);
    let maxRun = 0;
    if (matches) {
        for (const run of matches) {
            if (run.length > maxRun) maxRun = run.length;
        }
    }
    const ticks = "`".repeat(maxRun + 1);
    const needsSpace = codeText.startsWith("`") || codeText.endsWith("`") ||
        (codeText.startsWith(" ") && codeText.endsWith(" ") && codeText.trim().length > 0);
    return needsSpace ? `${ticks} ${codeText} ${ticks}` : `${ticks}${codeText}${ticks}`;
}

function chooseCodeFence(codeText, lang = "") {
    const useTilde = String(lang).includes("`");
    const fenceChar = useTilde ? "~" : "`";
    const regex = useTilde ? /~+/g : /`+/g;
    const matches = String(codeText ?? "").match(regex);
    let maxRun = 2;
    if (matches) {
        for (const run of matches) {
            if (run.length > maxRun) maxRun = run.length;
        }
    }
    return fenceChar.repeat(Math.max(3, maxRun + 1));
}

let dynamicTaskCounter = 0;
function nextEditorTaskLabelId() {
    dynamicTaskCounter += 1;
    return `editor-task-item-label-${dynamicTaskCounter}`;
}

export function parseHtmlToNodeTree(htmlString) {
    const voidTags = new Set(["BR", "HR", "INPUT", "IMG", "META", "LINK"]);
    const booleanAttrs = new Set(["checked", "disabled", "hidden", "readonly", "required", "multiple", "selected"]);

    function serializeNodeToHtml(node) {
        if (!node) return "";
        if (node.nodeType === 3) {
            return escapeHtml(node.nodeValue ?? node.textContent ?? "");
        }
        if (node.nodeType !== 1) return "";
        const upper = String(node.tagName || "").toUpperCase();
        const tag = upper.toLowerCase();
        const attrs = { ...(node.attributes || {}) };
        if (upper === "INPUT" && typeof node.checked === "boolean") {
            if (node.checked) {
                if (!("checked" in attrs)) attrs.checked = "";
            } else {
                delete attrs.checked;
            }
        }
        let attrStr = "";
        for (const [k, v] of Object.entries(attrs)) {
            if (v === null || v === undefined) continue;
            if (v === "" && booleanAttrs.has(k)) {
                attrStr += ` ${k}`;
            } else {
                attrStr += ` ${k}="${escapeHtml(v)}"`;
            }
        }
        if (voidTags.has(upper)) {
            return `<${tag}${attrStr}>`;
        }
        const inner = Array.from(node.childNodes || []).map(serializeNodeToHtml).join("");
        return `<${tag}${attrStr}>${inner}</${tag}>`;
    }

    function createNodeElement(upper, attributes = {}, parent = null) {
        return {
            nodeType: 1,
            tagName: upper,
            attributes,
            checked: "checked" in attributes,
            parentNode: parent,
            parentElement: parent,
            childNodes: [],
            get children() {
                return this.childNodes.filter((c) => c?.nodeType === 1);
            },
            getAttribute(k) {
                const key = String(k).toLowerCase();
                return key in this.attributes ? this.attributes[key] : null;
            },
            setAttribute(k, v) {
                const key = String(k).toLowerCase();
                this.attributes[key] = String(v ?? "");
                if (key === "checked") {
                    this.checked = true;
                }
            },
            removeAttribute(k) {
                const key = String(k).toLowerCase();
                delete this.attributes[key];
                if (key === "checked") {
                    this.checked = false;
                }
            },
            hasAttribute(k) {
                return String(k).toLowerCase() in this.attributes;
            },
            get textContent() {
                return this.childNodes.map((c) => c.textContent ?? c.nodeValue ?? "").join("");
            },
            set textContent(val) {
                const text = String(val ?? "");
                this.childNodes = text ? [{
                    nodeType: 3,
                    nodeValue: text,
                    textContent: text,
                    parentNode: this,
                    parentElement: this,
                }] : [];
            },
            get innerHTML() {
                return Array.from(this.childNodes || []).map(serializeNodeToHtml).join("");
            },
            set innerHTML(val) {
                const parsed = parseHtmlToNodeTree(String(val ?? ""));
                this.childNodes = parsed.childNodes;
                for (const child of this.childNodes) {
                    child.parentNode = this;
                    child.parentElement = this;
                }
            },
        };
    }

    const root = createNodeElement("DIV", {}, null);
    const stack = [root];
    const tokenRegex = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[a-zA-Z0-9_:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>|([^<]+)/g;
    let match;
    while ((match = tokenRegex.exec(String(htmlString ?? ""))) !== null) {
        const [, closeTag, openTag, attrStr, selfClosing, textChunk] = match;
        const parent = stack[stack.length - 1];
        if (textChunk !== undefined) {
            const decoded = unescapeHtml(textChunk);
            parent.childNodes.push({
                nodeType: 3,
                nodeValue: decoded,
                textContent: decoded,
                parentNode: parent,
                parentElement: parent,
            });
        } else if (closeTag) {
            const upper = closeTag.toUpperCase();
            for (let idx = stack.length - 1; idx > 0; idx--) {
                if (stack[idx].tagName === upper) {
                    stack.length = idx;
                    break;
                }
            }
        } else if (openTag) {
            const upper = openTag.toUpperCase();
            const attributes = {};
            const attrRegex = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
            let attrMatch;
            while ((attrMatch = attrRegex.exec(attrStr || "")) !== null) {
                const attrName = attrMatch[1].toLowerCase();
                const rawVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
                attributes[attrName] = unescapeHtml(rawVal);
            }
            const el = createNodeElement(upper, attributes, parent);
            parent.childNodes.push(el);
            if (!selfClosing && !voidTags.has(upper)) {
                stack.push(el);
            }
        }
    }
    return root;
}

export function serializeEditableDomToMarkdown(containerOrHtml, options = {}) {
    const rootNode = typeof containerOrHtml === "string"
        ? parseHtmlToNodeTree(containerOrHtml)
        : containerOrHtml;
    if (!rootNode) return "";
    const rawSourceMarkdown = typeof rootNode?._sourceMarkdown === "string"
        ? rootNode._sourceMarkdown
        : options?.sourceMarkdown;
    const sourceLines = typeof rawSourceMarkdown === "string"
        ? rawSourceMarkdown.replace(/\r\n/g, "\n").split("\n")
        : null;

    function getTag(node) {
        return String(node?.tagName || node?.nodeName || "").toUpperCase();
    }

    function getAttr(node, name) {
        if (typeof node?.getAttribute === "function") {
            return node.getAttribute(name);
        }
        return null;
    }

    function isCheckboxInput(node) {
        return node?.nodeType === 1 && getTag(node) === "INPUT" &&
            String(getAttr(node, "type") || "").toLowerCase() === "checkbox";
    }

    function isCheckedInput(node) {
        if (!node) return false;
        if (typeof node.checked === "boolean") return node.checked;
        return getAttr(node, "checked") !== null;
    }

    function wrapMarker(inner, marker) {
        if (!inner || !inner.trim()) return inner;
        const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
        if (!m) return `${marker}${inner}${marker}`;
        return `${m[1]}${marker}${m[2]}${marker}${m[3]}`;
    }

    function extractPreText(node) {
        let out = "";
        const children = Array.from(node?.childNodes || []);
        for (let idx = 0; idx < children.length; idx++) {
            const child = children[idx];
            if (child.nodeType === 3) {
                out += String(child.nodeValue ?? child.textContent ?? "");
            } else if (child.nodeType === 1) {
                const tag = getTag(child);
                if (tag === "BR") {
                    if (idx < children.length - 1) {
                        out += "\n";
                    }
                } else if (tag === "DIV" || tag === "P") {
                    if (out && !out.endsWith("\n")) out += "\n";
                    out += extractPreText(child);
                } else {
                    out += extractPreText(child);
                }
            }
        }
        return out.replace(/\u00a0/g, " ");
    }

    function serializeInlineNodes(nodes, context = {}) {
        let out = "";
        for (const node of Array.from(nodes || [])) {
            if (!node) continue;
            if (node.nodeType === 3) {
                const text = String(node.nodeValue ?? node.textContent ?? "").replace(/\u00a0/g, " ");
                out += context.inTable ? text.replace(/\n+/g, " ") : text;
                continue;
            }
            if (node.nodeType !== 1) continue;
            const tag = getTag(node);
            if (tag === "INPUT" || tag === "UL" || tag === "OL") continue;
            if (tag === "BR") {
                out += context.inTable ? " " : "\n";
                continue;
            }
            if (tag === "CODE") {
                const codeText = String(node.textContent ?? "").replace(/\u00a0/g, " ");
                out += chooseInlineCodeDelimiter(codeText);
                continue;
            }
            if (tag === "STRONG" || tag === "B") {
                out += wrapMarker(serializeInlineNodes(node.childNodes, context), "**");
                continue;
            }
            if (tag === "EM" || tag === "I") {
                out += wrapMarker(serializeInlineNodes(node.childNodes, context), "*");
                continue;
            }
            if (tag === "DEL" || tag === "S" || tag === "STRIKE") {
                out += wrapMarker(serializeInlineNodes(node.childNodes, context), "~~");
                continue;
            }
            if (tag === "A") {
                const imgSrc = getAttr(node, "data-md-image-src");
                if (imgSrc !== null) {
                    const imgAlt = getAttr(node, "data-md-image-alt") || "";
                    out += `![${imgAlt}](${imgSrc})`;
                    continue;
                }
                const href = getAttr(node, "data-md-href") || getAttr(node, "href") || "";
                const label = serializeInlineNodes(node.childNodes, context);
                out += `[${label}](${href})`;
                continue;
            }
            if (tag === "IMG") {
                const alt = getAttr(node, "alt") || "";
                const src = getAttr(node, "src") || "";
                out += `![${alt}](${src})`;
                continue;
            }
            if (tag === "SPAN") {
                const escaped = getAttr(node, "data-md-escaped");
                if (escaped !== null && escaped !== "") {
                    const children = Array.from(node.childNodes || []);
                    const firstChild = children[0];
                    if (
                        firstChild?.nodeType === 3 &&
                        String(firstChild.nodeValue ?? firstChild.textContent ?? "").startsWith(escaped)
                    ) {
                        const firstText = String(firstChild.nodeValue ?? firstChild.textContent ?? "").replace(/\u00a0/g, " ");
                        const formattedFirst = context.inTable ? firstText.replace(/\n+/g, " ") : firstText;
                        const rest = serializeInlineNodes(children.slice(1), context);
                        out += `\\${formattedFirst}${rest}`;
                    } else {
                        out += serializeInlineNodes(children, context);
                    }
                    continue;
                }
                const imgSrc = getAttr(node, "data-md-image-src");
                if (imgSrc !== null) {
                    const imgAlt = getAttr(node, "data-md-image-alt") || "";
                    out += `![${imgAlt}](${imgSrc})`;
                    continue;
                }
            }
            out += serializeInlineNodes(node.childNodes, context);
        }
        return out;
    }

    function serializeList(listNode, depth = 0) {
        const listTag = getTag(listNode);
        const lines = [];
        let olCounter = 1;
        for (const child of Array.from(listNode?.childNodes || [])) {
            if (child?.nodeType !== 1) continue;
            const childTag = getTag(child);
            if (childTag === "UL" || childTag === "OL") {
                const nested = serializeList(child, depth + 1);
                if (nested) lines.push(nested);
                continue;
            }
            if (childTag !== "LI") continue;

            let checkboxNode = null;
            const nestedLists = [];
            const inlineNodes = [];

            for (const liChild of Array.from(child.childNodes || [])) {
                if (liChild?.nodeType === 1) {
                    const liChildTag = getTag(liChild);
                    if (!checkboxNode && isCheckboxInput(liChild)) {
                        checkboxNode = liChild;
                        continue;
                    }
                    if (liChildTag === "UL" || liChildTag === "OL") {
                        nestedLists.push(liChild);
                        continue;
                    }
                }
                inlineNodes.push(liChild);
            }

            const inlineText = serializeInlineNodes(inlineNodes).replace(/\n+$/, "").trim();
            const indent = "  ".repeat(depth);
            const classAttr = String(getAttr(child, "class") || "");
            const isTask = Boolean(checkboxNode) || classAttr.split(/\s+/).includes("task-list-item");

            if (listTag === "OL") {
                const num = getAttr(child, "data-ol-num") || String(olCounter);
                olCounter++;
                if (isTask) {
                    const checked = isCheckedInput(checkboxNode);
                    lines.push(`${indent}${num}. [${checked ? "x" : " "}] ${inlineText}`);
                } else {
                    lines.push(`${indent}${num}.${inlineText ? ` ${inlineText}` : ""}`);
                }
            } else {
                const bullet = getAttr(child, "data-bullet") || "-";
                if (isTask) {
                    const checked = isCheckedInput(checkboxNode);
                    lines.push(`${indent}${bullet} [${checked ? "x" : " "}] ${inlineText}`);
                } else {
                    lines.push(`${indent}${bullet}${inlineText ? ` ${inlineText}` : ""}`);
                }
            }

            for (const nestedList of nestedLists) {
                const nestedSerialized = serializeList(nestedList, depth + 1);
                if (nestedSerialized) {
                    lines.push(nestedSerialized);
                }
            }
        }
        return lines.join("\n");
    }

    function serializeTable(tableNode) {
        const rows = [];
        function collectRows(parent) {
            for (const child of Array.from(parent?.childNodes || [])) {
                if (child?.nodeType !== 1) continue;
                const tag = getTag(child);
                if (tag === "TR") {
                    rows.push(child);
                } else if (tag === "THEAD" || tag === "TBODY" || tag === "TFOOT") {
                    collectRows(child);
                }
            }
        }
        collectRows(tableNode);
        if (rows.length === 0) return "";

        const parseCells = (trNode) => {
            const cells = [];
            for (const cell of Array.from(trNode.childNodes || [])) {
                if (cell?.nodeType !== 1) continue;
                const cellTag = getTag(cell);
                if (cellTag === "TH" || cellTag === "TD") {
                    cells.push(serializeInlineNodes(cell.childNodes, { inTable: true }).trim());
                }
            }
            return cells;
        };

        const parseAlignments = (trNode) => {
            const aligns = [];
            for (const cell of Array.from(trNode.childNodes || [])) {
                if (cell?.nodeType !== 1) continue;
                const cellTag = getTag(cell);
                if (cellTag === "TH" || cellTag === "TD") {
                    const align = String(getAttr(cell, "data-align") || "").toLowerCase();
                    if (align === "left") aligns.push(":---");
                    else if (align === "center") aligns.push(":---:");
                    else if (align === "right") aligns.push("---:");
                    else aligns.push("---");
                }
            }
            return aligns;
        };

        const headerCells = parseCells(rows[0]);
        if (headerCells.length === 0) return "";
        const alignCells = parseAlignments(rows[0]);
        const out = [
            `| ${headerCells.join(" | ")} |`,
            `| ${alignCells.join(" | ")} |`,
        ];
        for (let i = 1; i < rows.length; i++) {
            const rowCells = parseCells(rows[i]);
            if (rowCells.length > 0) {
                out.push(`| ${rowCells.join(" | ")} |`);
            }
        }
        return out.join("\n");
    }

    const blockTags = new Set(["H1", "H2", "H3", "H4", "H5", "H6", "P", "UL", "OL", "PRE", "BLOCKQUOTE", "TABLE", "HR", "DIV"]);

    function parseLineAttr(node, attrName) {
        const raw = getAttr(node, attrName);
        if (raw === null || raw === undefined || raw === "") return -1;
        const str = String(raw).trim();
        if (!/^\d+$/.test(str)) return -1;
        const n = Number.parseInt(str, 10);
        return Number.isSafeInteger(n) ? n : -1;
    }

    function serializeBlocksFromChildren(children, { isTopLevel = false } = {}) {
        const entries = [];
        let inlineBuffer = [];
        let lastEndLine = -1;

        function pushBlock(text, meta = { clean: false, startLine: -1, endLine: -1 }) {
            entries.push({ text, ...meta });
        }

        function flushInlineBuffer() {
            if (inlineBuffer.length === 0) return;
            const text = serializeInlineNodes(inlineBuffer).replace(/\n+$/, "").trim();
            inlineBuffer = [];
            if (text) pushBlock(text);
        }

        const childList = Array.from(children || []);
        const topLevelRanges = isTopLevel && sourceLines !== null
            ? childList.map((node) => {
                if (node?.nodeType !== 1 || !blockTags.has(getTag(node))) return null;
                const startLine = parseLineAttr(node, "data-md-start-line");
                const endLine = parseLineAttr(node, "data-md-end-line");
                if (startLine < 0 || endLine < startLine || endLine >= sourceLines.length) return null;
                return { startLine, endLine };
            })
            : null;

        for (let childIdx = 0; childIdx < childList.length; childIdx++) {
            const child = childList[childIdx];
            if (!child) continue;
            if (child.nodeType === 3) {
                const rawVal = String(child.nodeValue ?? child.textContent ?? "");
                if (rawVal.trim() || inlineBuffer.length > 0) {
                    inlineBuffer.push(child);
                }
                continue;
            }
            if (child.nodeType !== 1) continue;
            const tag = getTag(child);
            if (!blockTags.has(tag)) {
                inlineBuffer.push(child);
                continue;
            }

            flushInlineBuffer();

            let blockMeta = { clean: false, startLine: -1, endLine: -1 };
            if (isTopLevel && sourceLines !== null) {
                const range = topLevelRanges[childIdx];
                if (range) {
                    const { startLine, endLine } = range;
                    const isMonotonic = startLine > lastEndLine;
                    const isDirty = getAttr(child, "data-md-dirty") === "true";
                    const cleanSig = getAttr(child, "data-md-clean-sig");
                    const hasOverlappingSibling = topLevelRanges.some(
                        (other, idx) => idx !== childIdx && other !== null &&
                            startLine <= other.endLine && other.startLine <= endLine,
                    );
                    const sigMatches = cleanSig !== null
                        ? (typeof child.innerHTML === "string" && child.innerHTML === cleanSig)
                        : !hasOverlappingSibling;
                    if (isMonotonic && !isDirty && sigMatches) {
                        lastEndLine = endLine;
                        pushBlock(sourceLines.slice(startLine, endLine + 1).join("\n"), {
                            clean: true,
                            startLine,
                            endLine,
                        });
                        continue;
                    }
                    if (isMonotonic && !hasOverlappingSibling) {
                        blockMeta = { clean: false, startLine, endLine };
                    }
                }
            }

            if (/^H[1-6]$/.test(tag)) {
                const level = Number(tag[1]);
                const text = serializeInlineNodes(child.childNodes).replace(/\s*\n\s*/g, " ").trim();
                pushBlock(`${"#".repeat(level)}${text ? ` ${text}` : ""}`, blockMeta);
                continue;
            }
            if (tag === "P") {
                const text = serializeInlineNodes(child.childNodes).replace(/\n+$/, "").trim();
                if (text) pushBlock(text, blockMeta);
                continue;
            }
            if (tag === "HR") {
                pushBlock("---", blockMeta);
                continue;
            }
            if (tag === "UL" || tag === "OL") {
                const listMd = serializeList(child, 0);
                if (listMd) pushBlock(listMd, blockMeta);
                continue;
            }
            if (tag === "PRE") {
                const firstEl = Array.from(child.childNodes || []).find((n) => n?.nodeType === 1);
                const codeNode = firstEl && getTag(firstEl) === "CODE" ? firstEl : child;
                const lang = getAttr(codeNode, "data-code-lang") ||
                    getAttr(codeNode, "data-lang") ||
                    getAttr(child, "data-code-lang") ||
                    getAttr(child, "data-lang") ||
                    "";
                const codeText = extractPreText(codeNode);
                const fence = chooseCodeFence(codeText, lang);
                pushBlock(`${fence}${lang}\n${codeText}\n${fence}`, blockMeta);
                continue;
            }
            if (tag === "BLOCKQUOTE") {
                const bqChildNodes = Array.from(child.childNodes || []);
                const onlyParagraphs = bqChildNodes.every(
                    (n) => (n?.nodeType === 3 && !String(n.nodeValue ?? n.textContent ?? "").trim()) ||
                        (n?.nodeType === 1 && getTag(n) === "P"),
                );
                if (onlyParagraphs) {
                    const pLines = [];
                    for (const n of bqChildNodes) {
                        if (n?.nodeType === 1 && getTag(n) === "P") {
                            const pText = serializeInlineNodes(n.childNodes).replace(/\n+$/, "").trim();
                            for (const line of pText.split("\n")) {
                                pLines.push(line ? `> ${line}` : ">");
                            }
                        }
                    }
                    if (pLines.length > 0) pushBlock(pLines.join("\n"), blockMeta);
                } else {
                    const inner = serializeBlocksFromChildren(child.childNodes);
                    const bqLines = inner.split("\n").map((line) => (line ? `> ${line}` : ">"));
                    pushBlock(bqLines.join("\n"), blockMeta);
                }
                continue;
            }
            if (tag === "TABLE") {
                const tableMd = serializeTable(child);
                if (tableMd) pushBlock(tableMd, blockMeta);
                continue;
            }
            if (tag === "DIV") {
                const hasNestedBlock = Array.from(child.childNodes || []).some(
                    (n) => n?.nodeType === 1 && blockTags.has(getTag(n)),
                );
                if (hasNestedBlock) {
                    const nested = serializeBlocksFromChildren(child.childNodes);
                    if (nested) pushBlock(nested, blockMeta);
                } else {
                    const text = serializeInlineNodes(child.childNodes).replace(/\n+$/, "").trim();
                    if (text) pushBlock(text, blockMeta);
                }
            }
        }
        flushInlineBuffer();
        if (entries.length === 0) return "";
        let out = entries[0].text;
        for (let idx = 1; idx < entries.length; idx++) {
            const prev = entries[idx - 1];
            const curr = entries[idx];
            let sep = "\n\n";
            if (
                (prev.clean || curr.clean) &&
                sourceLines !== null &&
                prev.endLine >= 0 &&
                curr.startLine > prev.endLine
            ) {
                const betweenLines = sourceLines.slice(prev.endLine + 1, curr.startLine);
                if (betweenLines.every((line) => /^\s*$/.test(line))) {
                    if (prev.clean && curr.clean) {
                        sep = ["", ...betweenLines, ""].join("\n");
                    } else if (betweenLines.length >= 1) {
                        sep = ["", ...betweenLines, ""].join("\n");
                    }
                }
            }
            out += sep + curr.text;
        }
        return out;
    }

    return serializeBlocksFromChildren(rootNode.childNodes, { isTopLevel: true });
}

export const wysiwygToolbarItems = [
    { cmd: "bold", label: "<strong>B</strong>", title: "Bold (Cmd/Ctrl+B)", ariaLabel: "Bold" },
    { cmd: "italic", label: "<em>I</em>", title: "Italic (Cmd/Ctrl+I)", ariaLabel: "Italic" },
    { cmd: "strikeThrough", label: "<del>S</del>", title: "Strikethrough", ariaLabel: "Strikethrough" },
    { cmd: "inline-code", label: "<code>&lt;/&gt;</code>", title: "Inline code (Cmd/Ctrl+E)", ariaLabel: "Inline code" },
    { divider: true },
    { cmd: "h1", label: "H1", title: "Heading 1", ariaLabel: "Heading 1" },
    { cmd: "h2", label: "H2", title: "Heading 2", ariaLabel: "Heading 2" },
    { cmd: "h3", label: "H3", title: "Heading 3", ariaLabel: "Heading 3" },
    { divider: true },
    { cmd: "ul", label: "&bull; List", title: "Bullet list", ariaLabel: "Bullet list" },
    { cmd: "ol", label: "1. List", title: "Numbered list", ariaLabel: "Numbered list" },
    { cmd: "task-list", label: "&#9745; Task", title: "Task checklist", ariaLabel: "Task checklist" },
    { divider: true },
    { cmd: "blockquote", label: "&ldquo; Quote", title: "Quote", ariaLabel: "Quote" },
    { cmd: "code-block", label: "Code", title: "Code block", ariaLabel: "Code block" },
    { cmd: "link", label: "Link", title: "Insert link (Cmd/Ctrl+K)", ariaLabel: "Insert link" },
    { cmd: "hr", label: "&mdash;", title: "Horizontal divider", ariaLabel: "Horizontal divider" },
];

export function renderWysiwygToolbarHtml({ baseSequence = null } = {}) {
    const buttonsHtml = wysiwygToolbarItems.map((item) => {
        if (item.divider) {
            return '<span class="wysiwyg-divider" aria-hidden="true"></span>';
        }
        return `<button type="button" class="wysiwyg-tool-btn" data-wysiwyg-cmd="${escapeHtml(item.cmd)}" title="${escapeHtml(item.title)}" aria-label="${escapeHtml(item.ariaLabel)}">${item.label}</button>`;
    }).join("\n                    ");

    const revHintHtml = baseSequence !== undefined && baseSequence !== null && String(baseSequence).trim() !== ""
        ? `<span class="wysiwyg-rev-hint" id="edit-base-rev-label">Editing Revision ${escapeHtml(baseSequence)}</span>`
        : '<span class="wysiwyg-rev-hint">Editing</span>';

    return `<div class="wysiwyg-toolbar" id="wysiwyg-toolbar" role="toolbar" aria-label="Formatting options">
                    ${buttonsHtml}
                    ${revHintHtml}
                    <div class="wysiwyg-link-bar" id="wysiwyg-link-bar" hidden>
                        <input type="url" class="wysiwyg-link-input" id="wysiwyg-link-input" placeholder="https://example.com" aria-label="Link URL">
                        <button type="button" class="btn btn-primary" id="wysiwyg-link-apply">Apply</button>
                        <button type="button" class="btn" id="wysiwyg-link-cancel">Cancel</button>
                    </div>
                </div>`;
}

export function matchMarkdownInputRule(rawText, { tagName = "P", isTaskListItem = false } = {}) {
    const text = String(rawText ?? "").replace(/\u00a0/g, " ");
    const upperTag = String(tagName || "P").toUpperCase();

    if (upperTag === "PRE") return null;

    if (upperTag === "LI") {
        if (isTaskListItem) return null;
        const liTaskMatch = /^\[([ xX]?)\]\s(.*)$/.exec(text);
        if (liTaskMatch) {
            return {
                type: "li-task",
                checked: liTaskMatch[1].toLowerCase() === "x",
                text: liTaskMatch[2],
            };
        }
        return null;
    }

    if (!["P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6"].includes(upperTag)) {
        return null;
    }

    const headingMatch = /^(#{1,6})\s(.*)$/.exec(text);
    if (headingMatch) {
        return {
            type: "heading",
            level: headingMatch[1].length,
            text: headingMatch[2],
        };
    }

    const taskMatch = /^(?:([-*+])\s+)?\[([ xX]?)\]\s(.*)$/.exec(text);
    if (taskMatch) {
        return {
            type: "task-list",
            bullet: taskMatch[1] || "-",
            checked: taskMatch[2].toLowerCase() === "x",
            text: taskMatch[3],
        };
    }

    const ulMatch = /^([-*+])\s(.*)$/.exec(text);
    if (ulMatch) {
        return {
            type: "ul",
            bullet: ulMatch[1],
            text: ulMatch[2],
        };
    }

    const olMatch = /^(\d+)\.\s(.*)$/.exec(text);
    if (olMatch) {
        return {
            type: "ol",
            num: olMatch[1],
            text: olMatch[2],
        };
    }

    const bqMatch = /^>\s(.*)$/.exec(text);
    if (bqMatch) {
        return {
            type: "blockquote",
            text: bqMatch[1],
        };
    }

    if (/^---\s*$/.test(text)) {
        return { type: "hr" };
    }

    const fenceMatch = /^```([a-zA-Z0-9_-]*)\s+$/.exec(text);
    if (fenceMatch) {
        return {
            type: "code-block",
            lang: fenceMatch[1] || "",
        };
    }

    return null;
}

export function resolveEditorKeyShortcut(event, { inSurface = false, inTitle = false, inLinkInput = false } = {}) {
    if (!event) return null;
    if (event.isComposing || event.keyCode === 229) return null;
    const key = String(event.key || "");
    const lowerKey = key.toLowerCase();
    const mod = Boolean(event.metaKey || event.ctrlKey);

    if (mod && !event.shiftKey && !event.altKey && lowerKey === "s") {
        return { action: "save" };
    }

    if (inLinkInput) {
        if (key === "Enter") return { action: "apply-link" };
        if (key === "Escape") return { action: "cancel-link" };
        return null;
    }

    if (key === "Escape") {
        return { action: "cancel-edit" };
    }

    if (inTitle && key === "Enter") {
        return { action: "focus-body" };
    }

    if (inSurface) {
        if (mod && !event.shiftKey && !event.altKey) {
            if (lowerKey === "b") return { action: "command", cmd: "bold" };
            if (lowerKey === "i") return { action: "command", cmd: "italic" };
            if (lowerKey === "e") return { action: "command", cmd: "inline-code" };
            if (lowerKey === "k") return { action: "command", cmd: "link" };
        }
        if (key === "Tab") {
            return { action: event.shiftKey ? "outdent-list" : "indent-list" };
        }
    }

    return null;
}

export function placeCaretAtStart(element, doc = globalThis.document, win = globalThis.window) {
    if (!element || !doc || !win || typeof win.getSelection !== "function") return;
    try {
        const sel = win.getSelection();
        if (!sel) return;
        const range = doc.createRange();
        range.selectNodeContents(element);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
    } catch {
        // ignore selection errors
    }
}

export function getActiveBlockInSurface(surfaceEl, win = globalThis.window) {
    if (!surfaceEl || !win || typeof win.getSelection !== "function") return null;
    const sel = win.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    let node = sel.anchorNode;
    while (node && node !== surfaceEl) {
        if (
            node.nodeType === 1 &&
            ["P", "DIV", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "BLOCKQUOTE"].includes(node.tagName)
        ) {
            return node;
        }
        node = node.parentNode;
    }
    return null;
}

export function markBlockDirty(node, surfaceEl, win = globalThis.window) {
    let target = (!node || node === surfaceEl)
        ? (getActiveBlockInSurface(surfaceEl, win) || win?.getSelection?.()?.anchorNode || null)
        : node;
    if (!target || target === surfaceEl) return null;
    const surfaceChildren = Array.from(surfaceEl?.children || surfaceEl?.childNodes || []);
    let curr = target;
    let topBlock = null;
    while (curr && curr !== surfaceEl) {
        const parent = curr.parentNode || curr.parentElement;
        if (parent === surfaceEl || surfaceChildren.includes(curr)) {
            topBlock = curr;
            break;
        }
        if (!parent) {
            if (surfaceChildren.length === 0) {
                topBlock = curr;
            }
            break;
        }
        curr = parent;
    }
    if (!topBlock || (topBlock.nodeType !== undefined && topBlock.nodeType !== 1)) {
        return null;
    }
    if (typeof topBlock.setAttribute === "function") {
        topBlock.setAttribute("data-md-dirty", "true");
    } else if (topBlock.attributes && typeof topBlock.attributes === "object") {
        topBlock.attributes["data-md-dirty"] = "true";
    }
    return topBlock;
}

function stripLeadingCharsFromDom(container, count) {
    let remaining = count;
    const walk = (node) => {
        for (const child of Array.from(node.childNodes || [])) {
            if (remaining <= 0) break;
            if (child.nodeType === 3) {
                const val = String(child.nodeValue ?? "");
                if (val.length <= remaining) {
                    remaining -= val.length;
                    child.remove();
                } else {
                    child.nodeValue = val.slice(remaining);
                    remaining = 0;
                }
            } else if (child.nodeType === 1) {
                const tag = String(child.tagName || "").toUpperCase();
                if (tag !== "UL" && tag !== "OL" && tag !== "INPUT") {
                    walk(child);
                    if (child.childNodes.length === 0 && !["BR", "HR", "IMG", "INPUT"].includes(tag)) {
                        child.remove();
                    }
                }
            }
        }
    };
    walk(container);
}

function moveInlineChildren(source, target, doc) {
    const moved = [];
    for (const child of Array.from(source.childNodes || [])) {
        const tag = String(child?.tagName || "").toUpperCase();
        if (tag === "UL" || tag === "OL") continue;
        moved.push(child);
        target.appendChild(child);
    }
    if (moved.length === 0 && doc) {
        target.appendChild(doc.createElement("br"));
    }
}

export function applyMarkdownInputRule(surfaceEl, { doc = globalThis.document, win = globalThis.window, activeBlock = null, inputEvent = null } = {}) {
    if (inputEvent) {
        if (inputEvent.isComposing) return false;
        const inputType = String(inputEvent.inputType || "");
        if (inputType && inputType !== "insertText" && inputType !== "insertCompositionText") {
            return false;
        }
    }
    const block = activeBlock || getActiveBlockInSurface(surfaceEl, win);
    if (!block) return false;
    const isTaskListItem = Boolean(block.classList?.contains("task-list-item"));
    const rawBlockText = String(block.textContent ?? "").replace(/\u00a0/g, " ");
    const rule = matchMarkdownInputRule(rawBlockText, {
        tagName: block.tagName,
        isTaskListItem,
    });
    if (!rule) return false;

    const prefixLen = rawBlockText.length - String(rule.text ?? "").length;
    markBlockDirty(block, surfaceEl, win);

    if (rule.type === "li-task") {
        stripLeadingCharsFromDom(block, prefixLen);
        block.classList.add("task-list-item");
        block.setAttribute("data-bullet", block.getAttribute("data-bullet") || "-");
        const labelId = nextEditorTaskLabelId();
        const checkbox = doc.createElement("input");
        checkbox.type = "checkbox";
        checkbox.className = "task-list-item-checkbox";
        checkbox.setAttribute("aria-labelledby", labelId);
        if (rule.checked) {
            checkbox.checked = true;
            checkbox.setAttribute("checked", "");
        }
        const span = doc.createElement("span");
        span.className = "task-item-text";
        span.id = labelId;
        moveInlineChildren(block, span, doc);
        block.prepend(checkbox, span);
        markBlockDirty(block, surfaceEl, win);
        placeCaretAtStart(span, doc, win);
        return true;
    }

    if (rule.type === "heading") {
        stripLeadingCharsFromDom(block, prefixLen);
        const h = doc.createElement(`h${rule.level}`);
        moveInlineChildren(block, h, doc);
        block.replaceWith(h);
        markBlockDirty(h, surfaceEl, win);
        placeCaretAtStart(h, doc, win);
        return true;
    }

    if (rule.type === "task-list") {
        stripLeadingCharsFromDom(block, prefixLen);
        const labelId = nextEditorTaskLabelId();
        const ul = doc.createElement("ul");
        const li = doc.createElement("li");
        li.className = "task-list-item";
        li.setAttribute("data-bullet", rule.bullet);
        const checkbox = doc.createElement("input");
        checkbox.type = "checkbox";
        checkbox.className = "task-list-item-checkbox";
        checkbox.setAttribute("aria-labelledby", labelId);
        if (rule.checked) {
            checkbox.checked = true;
            checkbox.setAttribute("checked", "");
        }
        const span = doc.createElement("span");
        span.className = "task-item-text";
        span.id = labelId;
        moveInlineChildren(block, span, doc);
        li.append(checkbox, span);
        ul.appendChild(li);
        block.replaceWith(ul);
        markBlockDirty(ul, surfaceEl, win);
        placeCaretAtStart(span, doc, win);
        return true;
    }

    if (rule.type === "ul") {
        stripLeadingCharsFromDom(block, prefixLen);
        const ul = doc.createElement("ul");
        const li = doc.createElement("li");
        li.setAttribute("data-bullet", rule.bullet);
        moveInlineChildren(block, li, doc);
        ul.appendChild(li);
        block.replaceWith(ul);
        markBlockDirty(ul, surfaceEl, win);
        placeCaretAtStart(li, doc, win);
        return true;
    }

    if (rule.type === "ol") {
        stripLeadingCharsFromDom(block, prefixLen);
        const ol = doc.createElement("ol");
        const li = doc.createElement("li");
        li.setAttribute("data-ol-num", rule.num);
        moveInlineChildren(block, li, doc);
        ol.appendChild(li);
        block.replaceWith(ol);
        markBlockDirty(ol, surfaceEl, win);
        placeCaretAtStart(li, doc, win);
        return true;
    }

    if (rule.type === "blockquote") {
        stripLeadingCharsFromDom(block, prefixLen);
        const bq = doc.createElement("blockquote");
        const p = doc.createElement("p");
        moveInlineChildren(block, p, doc);
        bq.appendChild(p);
        block.replaceWith(bq);
        markBlockDirty(bq, surfaceEl, win);
        placeCaretAtStart(p, doc, win);
        return true;
    }

    if (rule.type === "hr") {
        const hr = doc.createElement("hr");
        const p = doc.createElement("p");
        p.innerHTML = "<br>";
        block.replaceWith(hr, p);
        markBlockDirty(hr, surfaceEl, win);
        markBlockDirty(p, surfaceEl, win);
        placeCaretAtStart(p, doc, win);
        return true;
    }

    if (rule.type === "code-block") {
        const pre = doc.createElement("pre");
        const code = doc.createElement("code");
        if (rule.lang) {
            pre.setAttribute("data-code-lang", rule.lang);
            code.setAttribute("data-lang", rule.lang);
            code.setAttribute("data-code-lang", rule.lang);
        }
        code.innerHTML = "<br>";
        pre.appendChild(code);
        block.replaceWith(pre);
        markBlockDirty(pre, surfaceEl, win);
        placeCaretAtStart(code, doc, win);
        return true;
    }

    return false;
}

export function executeWysiwygCommand(cmd, {
    surfaceEl,
    doc = globalThis.document,
    win = globalThis.window,
    activeBlock = null,
    onOpenLinkBar,
    onMutated,
} = {}) {
    if (!surfaceEl || !cmd) return false;
    if (typeof surfaceEl.focus === "function") {
        surfaceEl.focus();
    }

    if (cmd === "link") {
        let savedRange = null;
        if (win && typeof win.getSelection === "function") {
            const sel = win.getSelection();
            if (sel && sel.rangeCount > 0) {
                savedRange = sel.getRangeAt(0).cloneRange();
            }
        }
        onOpenLinkBar?.(savedRange);
        return true;
    }

    const initialBlock = activeBlock || getActiveBlockInSurface(surfaceEl, win);

    if (cmd === "bold" || cmd === "italic" || cmd === "strikeThrough") {
        markBlockDirty(initialBlock, surfaceEl, win);
        doc?.execCommand?.(cmd, false, null);
        markBlockDirty(getActiveBlockInSurface(surfaceEl, win) || initialBlock, surfaceEl, win);
        onMutated?.();
        return true;
    }

    if (cmd === "inline-code") {
        const sel = win?.getSelection?.();
        if (!sel || sel.rangeCount === 0) return false;
        markBlockDirty(initialBlock, surfaceEl, win);
        const range = sel.getRangeAt(0);
        const anchorParent = sel.anchorNode?.parentElement;
        if (anchorParent && anchorParent.tagName === "CODE" && anchorParent.parentElement?.tagName !== "PRE") {
            const textNode = doc.createTextNode(anchorParent.textContent || "");
            anchorParent.replaceWith(textNode);
            markBlockDirty(textNode, surfaceEl, win);
        } else {
            const selectedText = range.toString() || "code";
            const codeEl = doc.createElement("code");
            codeEl.textContent = selectedText;
            range.deleteContents();
            range.insertNode(codeEl);
            markBlockDirty(codeEl, surfaceEl, win);
        }
        onMutated?.();
        return true;
    }

    if (cmd === "h1" || cmd === "h2" || cmd === "h3") {
        const targetTag = cmd.toUpperCase();
        const block = initialBlock;
        markBlockDirty(block, surfaceEl, win);
        if (block && block.tagName === targetTag) {
            doc?.execCommand?.("formatBlock", false, "P");
        } else {
            doc?.execCommand?.("formatBlock", false, targetTag);
        }
        markBlockDirty(getActiveBlockInSurface(surfaceEl, win) || block, surfaceEl, win);
        onMutated?.();
        return true;
    }

    if (cmd === "ul") {
        markBlockDirty(initialBlock, surfaceEl, win);
        doc?.execCommand?.("insertUnorderedList", false, null);
        markBlockDirty(getActiveBlockInSurface(surfaceEl, win) || initialBlock, surfaceEl, win);
        onMutated?.();
        return true;
    }

    if (cmd === "ol") {
        markBlockDirty(initialBlock, surfaceEl, win);
        doc?.execCommand?.("insertOrderedList", false, null);
        markBlockDirty(getActiveBlockInSurface(surfaceEl, win) || initialBlock, surfaceEl, win);
        onMutated?.();
        return true;
    }

    if (cmd === "task-list") {
        const block = initialBlock;
        markBlockDirty(block, surfaceEl, win);
        const labelId = nextEditorTaskLabelId();
        if (!block) {
            const ul = doc.createElement("ul");
            ul.innerHTML = `<li class="task-list-item" data-bullet="-"><input type="checkbox" class="task-list-item-checkbox" aria-labelledby="${labelId}"><span class="task-item-text" id="${labelId}"><br></span></li>`;
            surfaceEl.appendChild(ul);
            markBlockDirty(ul, surfaceEl, win);
            placeCaretAtStart(ul.querySelector(".task-item-text"), doc, win);
        } else if (block.tagName === "LI") {
            if (block.classList.contains("task-list-item")) {
                block.classList.remove("task-list-item");
                for (const child of Array.from(block.childNodes || [])) {
                    const tag = String(child?.tagName || "").toUpperCase();
                    if (tag === "INPUT" && String(child.getAttribute?.("type") || "").toLowerCase() === "checkbox") {
                        child.remove();
                    } else if (tag === "SPAN" && child.classList?.contains("task-item-text")) {
                        child.replaceWith(...Array.from(child.childNodes || []));
                    }
                }
                markBlockDirty(block, surfaceEl, win);
                placeCaretAtStart(block, doc, win);
            } else {
                block.classList.add("task-list-item");
                if (!block.getAttribute("data-bullet") && !block.getAttribute("data-ol-num")) {
                    block.setAttribute("data-bullet", "-");
                }
                const checkbox = doc.createElement("input");
                checkbox.type = "checkbox";
                checkbox.className = "task-list-item-checkbox";
                checkbox.setAttribute("aria-labelledby", labelId);
                const span = doc.createElement("span");
                span.className = "task-item-text";
                span.id = labelId;
                moveInlineChildren(block, span, doc);
                block.prepend(checkbox, span);
                markBlockDirty(block, surfaceEl, win);
                placeCaretAtStart(span, doc, win);
            }
        } else {
            const ul = doc.createElement("ul");
            const li = doc.createElement("li");
            li.className = "task-list-item";
            li.setAttribute("data-bullet", "-");
            const checkbox = doc.createElement("input");
            checkbox.type = "checkbox";
            checkbox.className = "task-list-item-checkbox";
            checkbox.setAttribute("aria-labelledby", labelId);
            const span = doc.createElement("span");
            span.className = "task-item-text";
            span.id = labelId;
            moveInlineChildren(block, span, doc);
            li.append(checkbox, span);
            ul.appendChild(li);
            block.replaceWith(ul);
            markBlockDirty(ul, surfaceEl, win);
            placeCaretAtStart(span, doc, win);
        }
        onMutated?.();
        return true;
    }

    if (cmd === "blockquote") {
        const block = initialBlock;
        markBlockDirty(block, surfaceEl, win);
        const existingBq = block?.closest?.("blockquote");
        if (existingBq) {
            const children = Array.from(existingBq.childNodes || []).filter(
                (n) => n.nodeType === 1 || (n.nodeType === 3 && String(n.nodeValue ?? "").trim()),
            );
            if (children.length > 0 && children.every((n) => n.nodeType === 1 && n.tagName === "P")) {
                const firstChild = children[0];
                existingBq.replaceWith(...children);
                for (const child of children) {
                    markBlockDirty(child, surfaceEl, win);
                }
                placeCaretAtStart(firstChild, doc, win);
            } else {
                const p = doc.createElement("p");
                p.innerHTML = existingBq.innerHTML || "<br>";
                existingBq.replaceWith(p);
                markBlockDirty(p, surfaceEl, win);
                placeCaretAtStart(p, doc, win);
            }
        } else if (block) {
            const bq = doc.createElement("blockquote");
            const p = doc.createElement("p");
            moveInlineChildren(block, p, doc);
            bq.appendChild(p);
            const listParent = block.tagName === "LI" ? block.parentElement : null;
            if (listParent && (listParent.tagName === "UL" || listParent.tagName === "OL") && listParent.children.length === 1) {
                listParent.replaceWith(bq);
            } else if (listParent && (listParent.tagName === "UL" || listParent.tagName === "OL")) {
                block.remove();
                markBlockDirty(listParent, surfaceEl, win);
                listParent.after(bq);
            } else {
                block.replaceWith(bq);
            }
            markBlockDirty(bq, surfaceEl, win);
            placeCaretAtStart(p, doc, win);
        }
        onMutated?.();
        return true;
    }

    if (cmd === "code-block") {
        const block = initialBlock;
        markBlockDirty(block, surfaceEl, win);
        const existingPre = block?.closest?.("pre") || (block?.tagName === "PRE" ? block : null);
        if (existingPre) {
            const p = doc.createElement("p");
            p.textContent = existingPre.textContent || "";
            existingPre.replaceWith(p);
            markBlockDirty(p, surfaceEl, win);
            placeCaretAtStart(p, doc, win);
        } else if (block) {
            const pre = doc.createElement("pre");
            const code = doc.createElement("code");
            code.textContent = block.textContent || "";
            pre.appendChild(code);
            const listParent = block.tagName === "LI" ? block.parentElement : null;
            if (listParent && (listParent.tagName === "UL" || listParent.tagName === "OL") && listParent.children.length === 1) {
                listParent.replaceWith(pre);
            } else if (listParent && (listParent.tagName === "UL" || listParent.tagName === "OL")) {
                block.remove();
                markBlockDirty(listParent, surfaceEl, win);
                listParent.after(pre);
            } else {
                block.replaceWith(pre);
            }
            markBlockDirty(pre, surfaceEl, win);
            placeCaretAtStart(code, doc, win);
        }
        onMutated?.();
        return true;
    }

    if (cmd === "hr") {
        const block = initialBlock;
        const hr = doc.createElement("hr");
        const p = doc.createElement("p");
        p.innerHTML = "<br>";
        if (block && typeof block.after === "function") {
            block.after(hr, p);
        } else {
            surfaceEl.append(hr, p);
        }
        markBlockDirty(hr, surfaceEl, win);
        markBlockDirty(p, surfaceEl, win);
        placeCaretAtStart(p, doc, win);
        onMutated?.();
        return true;
    }

    return false;
}
