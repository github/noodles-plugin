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
                    let seenParagraph = false;
                    for (const n of bqChildNodes) {
                        if (n?.nodeType === 1 && getTag(n) === "P") {
                            if (seenParagraph) {
                                pLines.push(">");
                            }
                            seenParagraph = true;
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

const octiconPaths16 = {
    pencil: "M11.013 1.427a1.75 1.75 0 0 1 2.474 0l1.086 1.086a1.75 1.75 0 0 1 0 2.474l-8.61 8.61c-.21.21-.47.364-.756.445l-3.251.93a.75.75 0 0 1-.927-.928l.929-3.25c.081-.286.235-.547.445-.758l8.61-8.61Zm.176 4.823L9.75 4.81l-6.286 6.287a.253.253 0 0 0-.064.108l-.558 1.953 1.953-.558a.253.253 0 0 0 .108-.064Zm1.238-3.763a.25.25 0 0 0-.354 0L10.811 3.75l1.439 1.44 1.263-1.263a.25.25 0 0 0 0-.354Z",
    code: "m11.28 3.22 4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734L13.94 8l-3.72-3.72a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215Zm-6.56 0a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042L2.06 8l3.72 3.72a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L.47 8.53a.75.75 0 0 1 0-1.06Z",
    heading: "M3.75 2a.75.75 0 0 1 .75.75V7h7V2.75a.75.75 0 0 1 1.5 0v10.5a.75.75 0 0 1-1.5 0V8.5h-7v4.75a.75.75 0 0 1-1.5 0V2.75A.75.75 0 0 1 3.75 2Z",
    typography: "M6.71 10H2.332l-.874 2.498a.75.75 0 0 1-1.415-.496l3.39-9.688a1.217 1.217 0 0 1 2.302.018l3.227 9.681a.75.75 0 0 1-1.423.474Zm3.13-4.358C10.53 4.374 11.87 4 13 4c1.5 0 3 .939 3 2.601v5.649a.75.75 0 0 1-1.448.275C13.995 12.82 13.3 13 12.5 13c-.77 0-1.514-.231-2.078-.709-.577-.488-.922-1.199-.922-2.041 0-.694.265-1.411.887-1.944C11 7.78 11.88 7.5 13 7.5h1.5v-.899c0-.54-.5-1.101-1.5-1.101-.869 0-1.528.282-1.84.858a.75.75 0 1 1-1.32-.716ZM6.21 8.5 4.574 3.594 2.857 8.5Zm8.29.5H13c-.881 0-1.375.22-1.637.444-.253.217-.363.5-.363.806 0 .408.155.697.39.896.249.21.63.354 1.11.354.732 0 1.26-.209 1.588-.449.35-.257.412-.495.412-.551Z",
    check: "M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z",
    bold: "M4 2h4.5a3.501 3.501 0 0 1 2.852 5.53A3.499 3.499 0 0 1 9.5 14H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Zm1 7v3h4.5a1.5 1.5 0 0 0 0-3Zm3.5-2a1.5 1.5 0 0 0 0-3H5v3Z",
    italic: "M6 2.75A.75.75 0 0 1 6.75 2h6.5a.75.75 0 0 1 0 1.5h-2.505l-3.858 9H9.25a.75.75 0 0 1 0 1.5h-6.5a.75.75 0 0 1 0-1.5h2.505l3.858-9H6.75A.75.75 0 0 1 6 2.75Z",
    strikethrough: "M11.055 8.5c.524.536.815 1.257.811 2.007a3.133 3.133 0 0 1-1.12 2.408C9.948 13.597 8.748 14 7.096 14c-1.706 0-3.104-.607-3.902-1.377a.751.751 0 0 1 1.042-1.079c.48.463 1.487.956 2.86.956 1.422 0 2.232-.346 2.676-.726.435-.372.594-.839.594-1.267 0-.472-.208-.857-.647-1.197-.448-.346-1.116-.623-1.951-.81H1.75a.75.75 0 0 1 0-1.5h12.5a.75.75 0 0 1 0 1.5ZM7.581 3.25c-2.036 0-2.778 1.082-2.778 1.786 0 .055.002.107.006.157a.75.75 0 0 1-1.496.114 3.506 3.506 0 0 1-.01-.271c0-1.832 1.75-3.286 4.278-3.286 1.418 0 2.721.58 3.514 1.093a.75.75 0 1 1-.814 1.26c-.64-.414-1.662-.853-2.7-.853Z",
    quote: "M1.75 2.5h10.5a.75.75 0 0 1 0 1.5H1.75a.75.75 0 0 1 0-1.5Zm4 5h8.5a.75.75 0 0 1 0 1.5h-8.5a.75.75 0 0 1 0-1.5Zm0 5h8.5a.75.75 0 0 1 0 1.5h-8.5a.75.75 0 0 1 0-1.5ZM2.5 7.75v6a.75.75 0 0 1-1.5 0v-6a.75.75 0 0 1 1.5 0Z",
    fileCode: "M4 1.75C4 .784 4.784 0 5.75 0h5.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v8.586A1.75 1.75 0 0 1 14.25 15h-9a.75.75 0 0 1 0-1.5h9a.25.25 0 0 0 .25-.25V6h-2.75A1.75 1.75 0 0 1 10 4.25V1.5H5.75a.25.25 0 0 0-.25.25v2.5a.75.75 0 0 1-1.5 0Zm1.72 4.97a.75.75 0 0 1 1.06 0l2 2a.75.75 0 0 1 0 1.06l-2 2a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l1.47-1.47-1.47-1.47a.75.75 0 0 1 0-1.06ZM3.28 7.78 1.81 9.25l1.47 1.47a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018l-2-2a.75.75 0 0 1 0-1.06l2-2a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042Zm8.22-6.218V4.25c0 .138.112.25.25.25h2.688l-.011-.013-2.914-2.914-.013-.011Z",
    link: "m7.775 3.275 1.25-1.25a3.5 3.5 0 1 1 4.95 4.95l-2.5 2.5a3.5 3.5 0 0 1-4.95 0 .751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018 1.998 1.998 0 0 0 2.83 0l2.5-2.5a2.002 2.002 0 0 0-2.83-2.83l-1.25 1.25a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042Zm-4.69 9.64a1.998 1.998 0 0 0 2.83 0l1.25-1.25a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042l-1.25 1.25a3.5 3.5 0 1 1-4.95-4.95l2.5-2.5a3.5 3.5 0 0 1 4.95 0 .751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018 1.998 1.998 0 0 0-2.83 0l-2.5 2.5a1.998 1.998 0 0 0 0 2.83Z",
    listUnordered: "M5.75 2.5h8.5a.75.75 0 0 1 0 1.5h-8.5a.75.75 0 0 1 0-1.5Zm0 5h8.5a.75.75 0 0 1 0 1.5h-8.5a.75.75 0 0 1 0-1.5Zm0 5h8.5a.75.75 0 0 1 0 1.5h-8.5a.75.75 0 0 1 0-1.5ZM2 14a1 1 0 1 1 0-2 1 1 0 0 1 0 2Zm1-6a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM2 4a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z",
    listOrdered: "M5 3.25a.75.75 0 0 1 .75-.75h8.5a.75.75 0 0 1 0 1.5h-8.5A.75.75 0 0 1 5 3.25Zm0 5a.75.75 0 0 1 .75-.75h8.5a.75.75 0 0 1 0 1.5h-8.5A.75.75 0 0 1 5 8.25Zm0 5a.75.75 0 0 1 .75-.75h8.5a.75.75 0 0 1 0 1.5h-8.5a.75.75 0 0 1-.75-.75ZM.924 10.32a.5.5 0 0 1-.851-.525l.001-.001.001-.002.002-.004.007-.011c.097-.144.215-.273.348-.384.228-.19.588-.392 1.068-.392.468 0 .858.181 1.126.484.259.294.377.673.377 1.038 0 .987-.686 1.495-1.156 1.845l-.047.035c-.303.225-.522.4-.654.597h1.357a.5.5 0 0 1 0 1H.5a.5.5 0 0 1-.5-.5c0-1.005.692-1.52 1.167-1.875l.035-.025c.531-.396.8-.625.8-1.078a.57.57 0 0 0-.128-.376C1.806 10.068 1.695 10 1.5 10a.658.658 0 0 0-.429.163.835.835 0 0 0-.144.153ZM2.003 2.5V6h.503a.5.5 0 0 1 0 1H.5a.5.5 0 0 1 0-1h.503V3.308l-.28.14a.5.5 0 0 1-.446-.895l1.003-.5a.5.5 0 0 1 .723.447Z",
    tasklist: "M2 2h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Zm4.655 8.595a.75.75 0 0 1 0 1.06L4.03 14.28a.75.75 0 0 1-1.06 0l-1.5-1.5a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215l.97.97 2.095-2.095a.75.75 0 0 1 1.06 0ZM9.75 2.5h5.5a.75.75 0 0 1 0 1.5h-5.5a.75.75 0 0 1 0-1.5Zm0 5h5.5a.75.75 0 0 1 0 1.5h-5.5a.75.75 0 0 1 0-1.5Zm0 5h5.5a.75.75 0 0 1 0 1.5h-5.5a.75.75 0 0 1 0-1.5Zm-7.25-9v3h3v-3Z",
    horizontalRule: "M0 7.75A.75.75 0 0 1 .75 7h14.5a.75.75 0 0 1 0 1.5H.75A.75.75 0 0 1 0 7.75Z",
};

function renderOcticonSvg(name, size = 16) {
    const d = octiconPaths16[name];
    if (!d) return "";
    return `<svg class="octicon octicon-${escapeHtml(name)}" xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="${d}"></path></svg>`;
}

export const headingMenuItems = [
    { cmd: "p", blockTag: "P", label: "Paragraph", iconName: "typography", icon: renderOcticonSvg("typography", 16) },
    { cmd: "h1", blockTag: "H1", label: "Heading 1", iconName: "heading", icon: renderOcticonSvg("heading", 16) },
    { cmd: "h2", blockTag: "H2", label: "Heading 2", iconName: "heading", icon: renderOcticonSvg("heading", 16) },
    { cmd: "h3", blockTag: "H3", label: "Heading 3", iconName: "heading", icon: renderOcticonSvg("heading", 16) },
];

export const wysiwygToolbarItems = [
    { type: "heading-menu", cmd: "heading", iconName: "heading", icon: renderOcticonSvg("heading", 16), title: "Heading", ariaLabel: "Heading" },
    { cmd: "bold", toggle: true, iconName: "bold", icon: renderOcticonSvg("bold", 16), title: "Bold (Cmd/Ctrl+B)", ariaLabel: "Bold" },
    { cmd: "italic", toggle: true, iconName: "italic", icon: renderOcticonSvg("italic", 16), title: "Italic (Cmd/Ctrl+I)", ariaLabel: "Italic" },
    { cmd: "strikeThrough", toggle: true, iconName: "strikethrough", icon: renderOcticonSvg("strikethrough", 16), title: "Strikethrough", ariaLabel: "Strikethrough" },
    { cmd: "blockquote", toggle: true, iconName: "quote", icon: renderOcticonSvg("quote", 16), title: "Quote", ariaLabel: "Quote" },
    { cmd: "inline-code", toggle: true, iconName: "code", icon: renderOcticonSvg("code", 16), title: "Inline code (Cmd/Ctrl+E)", ariaLabel: "Inline code" },
    { cmd: "code-block", toggle: true, iconName: "fileCode", icon: renderOcticonSvg("fileCode", 16), title: "Code block", ariaLabel: "Code block" },
    { cmd: "link", toggle: false, popover: "link", iconName: "link", icon: renderOcticonSvg("link", 16), title: "Add link (Cmd/Ctrl+K)", ariaLabel: "Add link" },
    { divider: true },
    { cmd: "ul", toggle: true, iconName: "listUnordered", icon: renderOcticonSvg("listUnordered", 16), title: "Bullet list", ariaLabel: "Bullet list" },
    { cmd: "ol", toggle: true, iconName: "listOrdered", icon: renderOcticonSvg("listOrdered", 16), title: "Numbered list", ariaLabel: "Numbered list" },
    { cmd: "task-list", toggle: true, iconName: "tasklist", icon: renderOcticonSvg("tasklist", 16), title: "Task list", ariaLabel: "Task list" },
    { cmd: "hr", toggle: false, iconName: "horizontalRule", icon: renderOcticonSvg("horizontalRule", 16), title: "Horizontal divider", ariaLabel: "Horizontal divider" },
];

export function renderWysiwygToolbarHtml({
    mode = "live",
    activeBlockTag = "P",
    headingMenuOpen = false,
} = {}) {
    const isLive = mode !== "raw";
    const rawBlock = String(activeBlockTag || "").toUpperCase();
    const normalizedBlock = rawBlock === "DIV"
        ? "P"
        : (["P", "H1", "H2", "H3"].includes(rawBlock) ? rawBlock : "");
    const headingActive = /^H[1-6]$/.test(rawBlock);
    const checkSvg = renderOcticonSvg("check", 16);

    const headingMenuHtml = headingMenuItems.map((entry) => {
        const checked = normalizedBlock === entry.blockTag;
        return `<button type="button" class="toolbar-heading-menu-item" role="menuitemradio" data-wysiwyg-cmd="${escapeHtml(entry.cmd)}" aria-checked="${String(checked)}"><span class="toolbar-menu-check" aria-hidden="true">${checkSvg}</span><span class="toolbar-menu-visual" aria-hidden="true">${entry.icon}</span><span>${escapeHtml(entry.label)}</span></button>`;
    }).join("");

    const linkPopoverHtml = `<div class="wysiwyg-link-bar" id="wysiwyg-link-bar" role="dialog" aria-label="Insert link" hidden>
                            <input type="url" class="wysiwyg-link-input" id="wysiwyg-link-input" placeholder="https://example.com" aria-label="Link URL">
                            <button type="button" class="btn btn-primary" id="wysiwyg-link-apply">Apply</button>
                            <button type="button" class="btn" id="wysiwyg-link-cancel">Cancel</button>
                        </div>`;

    const buttonsHtml = wysiwygToolbarItems.map((item) => {
        if (item.divider) {
            return '<div aria-hidden="true" class="toolbar-divider"></div>';
        }
        if (item.type === "heading-menu") {
            return `<div class="toolbar-menu-anchor">
                        <button type="button" class="wysiwyg-tool-btn toolbar-icon-btn" id="toolbar-heading-trigger" aria-haspopup="menu" aria-expanded="${String(Boolean(headingMenuOpen))}" aria-pressed="${String(headingActive)}" title="${escapeHtml(item.title)}" aria-label="${escapeHtml(item.ariaLabel)}">${item.icon}</button>
                        <div class="toolbar-heading-menu" id="toolbar-heading-menu" role="menu" aria-label="Text styles"${headingMenuOpen ? "" : " hidden"}>${headingMenuHtml}</div>
                    </div>`;
        }
        const pressedAttr = item.toggle ? ' aria-pressed="false"' : "";
        const btnHtml = `<button type="button" class="wysiwyg-tool-btn toolbar-icon-btn" data-wysiwyg-cmd="${escapeHtml(item.cmd)}" title="${escapeHtml(item.title)}" aria-label="${escapeHtml(item.ariaLabel)}"${pressedAttr}>${item.icon}</button>`;
        if (item.popover === "link") {
            return `<div class="toolbar-popover-anchor">${btnHtml}${linkPopoverHtml}</div>`;
        }
        return btnHtml;
    }).join("\n                    ");

    const formattingControlsHtml = isLive
        ? `<div class="markdown-toolbar-controls" data-rich-composer-toolbar role="toolbar" aria-label="Formatting options">
                    ${buttonsHtml}
                </div>`
        : "";

    return `<div class="markdown-toolbar wysiwyg-toolbar" id="wysiwyg-toolbar" data-markdown-toolbar>
                <div class="segmented-radio-control" role="radiogroup" aria-label="Editor mode" data-segmented-pills>
                    <button type="button" class="segmented-radio-item" role="radio" data-editor-mode="live" aria-checked="${String(isLive)}" tabindex="${isLive ? "0" : "-1"}" aria-label="Rich text editing" title="Rich text editing">${renderOcticonSvg("pencil", 14)}</button>
                    <button type="button" class="segmented-radio-item" role="radio" data-editor-mode="raw" aria-checked="${String(!isLive)}" tabindex="${!isLive ? "0" : "-1"}" aria-label="Raw Markdown" title="Raw">${renderOcticonSvg("code", 14)}</button>
                </div>
                ${formattingControlsHtml}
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

export function resolveEditorKeyShortcut(event, { inSurface = false, inTitle = false, inLinkInput = false, inRawEditor = false } = {}) {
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

    if (inRawEditor) {
        return null;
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
        if (mod && event.shiftKey && !event.altKey && lowerKey === "x") {
            return { action: "command", cmd: "strikeThrough" };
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

export function queryActiveToolbarState(surfaceEl, doc = globalThis.document, win = globalThis.window) {
    const empty = {
        blockTag: "P",
        bold: false,
        italic: false,
        strikeThrough: false,
        "inline-code": false,
        blockquote: false,
        "code-block": false,
        ul: false,
        ol: false,
        "task-list": false,
    };
    if (!surfaceEl || !win || typeof win.getSelection !== "function") return empty;
    const sel = win.getSelection();
    if (!sel || sel.rangeCount === 0) return empty;
    const anchor = sel.anchorNode;
    if (!anchor || (typeof surfaceEl.contains === "function" && anchor !== surfaceEl && !surfaceEl.contains(anchor))) {
        return empty;
    }

    let hasStrong = false;
    let hasEm = false;
    let hasStrike = false;
    let hasInlineCode = false;
    let hasBlockquote = false;
    let hasPre = false;
    let listTag = null;
    let seenLi = false;
    let isTaskItem = false;
    let blockTag = null;

    let curr = anchor.nodeType === 1 ? anchor : anchor.parentElement;
    while (curr && curr !== surfaceEl) {
        const tag = String(curr.tagName || "").toUpperCase();
        if (tag === "STRONG" || tag === "B") hasStrong = true;
        if (tag === "EM" || tag === "I") hasEm = true;
        if (tag === "DEL" || tag === "S" || tag === "STRIKE") hasStrike = true;
        if (tag === "CODE" && String(curr.parentElement?.tagName || "").toUpperCase() !== "PRE") {
            hasInlineCode = true;
        }
        if (tag === "BLOCKQUOTE") hasBlockquote = true;
        if (tag === "PRE") hasPre = true;
        if (tag === "LI" && !seenLi) {
            seenLi = true;
            isTaskItem = Boolean(curr.classList?.contains("task-list-item"));
        }
        if (!listTag && (tag === "UL" || tag === "OL")) {
            listTag = tag;
        }
        if (!blockTag && ["P", "DIV", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "BLOCKQUOTE"].includes(tag)) {
            blockTag = tag === "DIV" ? "P" : tag;
        }
        curr = curr.parentElement;
    }
    if (!blockTag) {
        blockTag = "P";
    }

    let cmdBold = null;
    let cmdItalic = null;
    let cmdStrike = null;
    if (typeof doc?.queryCommandState === "function") {
        try { cmdBold = Boolean(doc.queryCommandState("bold")); } catch { cmdBold = null; }
        try { cmdItalic = Boolean(doc.queryCommandState("italic")); } catch { cmdItalic = null; }
        try { cmdStrike = Boolean(doc.queryCommandState("strikeThrough")); } catch { cmdStrike = null; }
    }

    return {
        blockTag,
        bold: cmdBold !== null ? cmdBold : hasStrong,
        italic: cmdItalic !== null ? cmdItalic : hasEm,
        strikeThrough: cmdStrike !== null ? cmdStrike : hasStrike,
        "inline-code": hasInlineCode,
        blockquote: hasBlockquote,
        "code-block": hasPre,
        ul: listTag === "UL" && !isTaskItem,
        ol: listTag === "OL" && !isTaskItem,
        "task-list": isTaskItem,
    };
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

    const normalizedCmd = cmd === "strikethrough" ? "strikeThrough" : cmd;

    if (normalizedCmd === "link") {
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

    if (normalizedCmd === "bold" || normalizedCmd === "italic" || normalizedCmd === "strikeThrough") {
        markBlockDirty(initialBlock, surfaceEl, win);
        doc?.execCommand?.(normalizedCmd, false, null);
        markBlockDirty(getActiveBlockInSurface(surfaceEl, win) || initialBlock, surfaceEl, win);
        onMutated?.();
        return true;
    }

    if (normalizedCmd === "inline-code") {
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

    if (normalizedCmd === "p" || normalizedCmd === "h1" || normalizedCmd === "h2" || normalizedCmd === "h3") {
        const targetTag = normalizedCmd.toUpperCase();
        const convertibleTags = new Set(["P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6"]);
        const selectedBlocks = [];
        const sel = win?.getSelection?.();
        const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
        if (range && !range.collapsed && typeof surfaceEl.querySelectorAll === "function" && typeof range.intersectsNode === "function") {
            const isBoundaryEndOnly = (blockEl) => {
                if (range.endOffset !== 0) return false;
                if (range.endContainer === blockEl) return true;
                let n = range.endContainer;
                while (n && n !== blockEl) {
                    if (n.previousSibling) return false;
                    n = n.parentNode;
                }
                return n === blockEl;
            };
            for (const candidate of surfaceEl.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li, pre, blockquote")) {
                if (range.intersectsNode(candidate) && !isBoundaryEndOnly(candidate)) {
                    selectedBlocks.push(candidate);
                }
            }
        }
        if (selectedBlocks.length === 0 && initialBlock) {
            selectedBlocks.push(initialBlock);
        }
        if (selectedBlocks.length > 0 && selectedBlocks.every((b) => String(b.tagName || "").toUpperCase() === targetTag)) {
            return true;
        }
        for (const b of selectedBlocks) {
            markBlockDirty(b, surfaceEl, win);
        }
        doc?.execCommand?.("formatBlock", false, targetTag);
        let replacedLast = null;
        for (const b of selectedBlocks) {
            const currentTag = String(b.tagName || "").toUpperCase();
            if (
                (b.isConnected !== false) &&
                currentTag !== targetTag &&
                convertibleTags.has(currentTag) &&
                typeof b.replaceWith === "function"
            ) {
                const replacement = doc.createElement(targetTag.toLowerCase());
                moveInlineChildren(b, replacement, doc);
                b.replaceWith(replacement);
                markBlockDirty(replacement, surfaceEl, win);
                replacedLast = replacement;
            } else {
                markBlockDirty(b, surfaceEl, win);
            }
        }
        const afterBlock = getActiveBlockInSurface(surfaceEl, win);
        if (replacedLast && selectedBlocks.length === 1) {
            placeCaretAtStart(replacedLast, doc, win);
        } else if (afterBlock) {
            markBlockDirty(afterBlock, surfaceEl, win);
        }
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
