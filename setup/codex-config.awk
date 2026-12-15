function fail(message) {
    print message > "/dev/stderr"
    exit 1
}

function trim(value) {
    sub(/^[[:space:]]+/, "", value)
    sub(/[[:space:]]+$/, "", value)
    return value
}

# Recognize the string arrays used by Codex tool filters without rewriting their lines.
function tool_array(value) {
    while ((value = trim(value)) !~ /^(#.*)?$/) {
        if (value ~ /^\][[:space:]]*(#.*)?$/)
            return 0
        if (array_comma ? !match(value, /^,/) : !match(value, "^" string_pattern))
            fail("Unsupported Noodles tool filter array; no configuration was changed.")
        value = substr(value, RLENGTH + 1)
        array_comma = !array_comma
    }
    return 1
}

# Parse only a one-line table of string headers. Refuse other shapes rather than rewrite them.
function headers(value, adding,    item, equals, name, kept, authorization, rest) {
    if (!sub(/^[[:space:]]*\{[[:space:]]*/, "", value))
        fail("Unsupported Noodles http_headers; use the harness's supported configuration controls.")
    rest = value
    while (rest !~ /^\}[[:space:]]*(#.*)?$/) {
        if (!match(rest, item_pattern))
            fail("Unsupported Noodles http_headers; use the harness's supported configuration controls.")
        item = substr(rest, 1, RLENGTH)
        rest = substr(rest, RLENGTH + 1)
        equals = index(item, "=")
        name = trim(substr(item, 1, equals - 1))
        gsub(/["\047]/, "", name)
        if (tolower(name) == "authorization") {
            authorization = 1
            if (adding && !replace)
                fail("An Authorization header already exists. Confirm replacement before using --replace-existing.")
        } else {
            kept = kept (kept == "" ? "" : ", ") trim(item)
        }
        rest = trim(rest)
        if (rest ~ /^\}[[:space:]]*(#.*)?$/)
            break
        if (!sub(/^,[[:space:]]*/, "", rest))
            fail("Unsupported Noodles http_headers; use the harness's supported configuration controls.")
    }
    if (!adding)
        return kept == "" && authorization
    sub(/^\}[[:space:]]*/, "", rest)
    return "http_headers = { " kept (kept == "" ? "" : ", ") \
        "Authorization = \"Bearer " token "\" }" (rest == "" ? "" : " " rest)
}

BEGIN {
    mcp = "(mcp_servers|\"mcp_servers\"|\047mcp_servers\047)"
    name = "(noodles-remote|\"noodles-remote\"|\047noodles-remote\047)"
    prefix = "^[[:space:]]*\\[[[:space:]]*" mcp "[[:space:]]*\\.[[:space:]]*" name "[[:space:]]*"
    table = prefix "\\][[:space:]]*(#.*)?$"
    key_pattern = "([A-Za-z0-9_-]+|\"[A-Za-z0-9_-]+\"|\047[A-Za-z0-9_-]+\047)"
    string_pattern = "(\"([^\"\\\\]|\\\\.)*\"|\047[^\047]*\047)"
    item_pattern = "^" key_pattern "[[:space:]]*=[[:space:]]*" string_pattern
    filter = "(enabled|disabled)_tools"
    filter_pattern = "^[[:space:]]*(" filter "|\"" filter "\"|\047" filter "\047)[[:space:]]*=[[:space:]]*\\["
    url = "https://api.githubcopilot.com/mcp/x/noodles"
    saving = action ~ /^save-token/
    if (saving && (getline token < tokenfile) != 1)
        exit 1
}

{ lines[NR] = $0 }

END {
    if (saving && token !~ /^[A-Za-z0-9_]+$/)
        fail("No valid token was supplied.")
    for (i = 1; i <= NR; i++) {
        line = lines[i]
        if (in_array) {
            group[i] = current
            continuation[i] = 1
            in_array = tool_array(line)
            continue
        }
        if (current && match(line, filter_pattern)) {
            value = substr(line, RLENGTH + 1)
            group[i] = current
            array_comma = 0
            in_array = tool_array(value)
            continue
        }
        if (line !~ /^[[:space:]]*#/ && (index(line, "\"\"\"") || index(line, "\047\047\047")))
            fail("Multiline TOML strings require manual setup; no configuration was changed.")
        if (line ~ table) {
            current = ++count
            start[current] = i
        } else if (line ~ /^[[:space:]]*\[/) {
            if (line ~ (prefix "\\.") || line ~ ("^[[:space:]]*\\[\\[[[:space:]]*" mcp "[[:space:]]*\\.[[:space:]]*" name))
                fail("Nested Noodles TOML tables require manual setup.")
            current = 0
        } else if (line ~ ("^[[:space:]]*" mcp "[[:space:]]*[.=]")) {
            fail("Inline or dotted MCP configuration requires manual setup.")
        }
        group[i] = current
    }
    if (in_array)
        fail("Unterminated Noodles tool filter array; no configuration was changed.")
    if (count > 1 && action != "repair")
        fail("Duplicate noodles-remote tables; run the targeted repair first.")
    if (action == "add-server" && count)
        exit
    if (action == "repair" && count < 2)
        fail("No duplicate noodles-remote table was found; no configuration was changed.")

    for (i = 1; i <= NR; i++) {
        line = lines[i]
        current = group[i]
        if (!current || i == start[current] || continuation[i] || line ~ /^[[:space:]]*(#.*)?$/)
            continue
        if (!match(line, "^[[:space:]]*" key_pattern "[[:space:]]*="))
            fail("Unsupported Noodles setting; use the harness's supported configuration controls.")
        field = substr(line, 1, RLENGTH - 1)
        gsub(/[[:space:]"\047]/, "", field)
        value = trim(substr(line, RLENGTH + 1))
        if (field == "url") {
            url_count[current]++
            quoted_url = "(\"" url "\"|\047" url "\047)"
            gsub(/\./, "[.]", quoted_url)
            if ((saving || action == "repair") && url_count[current] > 1)
                fail("A Noodles table contains duplicate URLs; no configuration was changed.")
            if ((saving || action == "repair" || current == count) &&
                value !~ ("^" quoted_url "[[:space:]]*(#.*)?$"))
                fail("Refusing to attach a token to an unexpected Noodles endpoint.")
        } else if (action == "repair" && current == count) {
            continue
        } else if (field == "http_headers") {
            if (saving) {
                if (seen_headers++)
                    fail("Duplicate http_headers; no configuration was changed.")
                lines[i] = headers(value, 1)
            } else if (!headers(value, 0)) {
                fail("An earlier Noodles table contains custom headers; repair it manually to preserve them.")
            }
        } else if (!saving) {
            fail("An earlier Noodles table contains custom settings; repair it manually to preserve them.")
        } else if (field ~ /^(bearer_token_env_var|env_http_headers|http_headers_helper|http_headers_helper_env_vars|oauth.*|command)$/) {
            fail("Noodles has a different authentication or transport configuration; use the harness's supported controls.")
        }
    }
    if (saving || action == "repair") {
        for (j = 1; j <= count; j++) {
            if (url_count[j] != 1)
                fail("A Noodles table lacks one unambiguous endpoint; no configuration was changed.")
        }
    } else if (count && url_count[count] != 1) {
        fail("Refusing to attach a token without one expected Noodles endpoint.")
    }
    for (i = 1; i <= NR; i++) {
        if (action == "repair" && group[i] && group[i] != count)
            continue
        print lines[i]
        if (saving && !seen_headers && i == start[count])
            print "http_headers = { Authorization = \"Bearer " token "\" }"
    }
    if (!count) {
        print "\n[mcp_servers.noodles-remote]\nurl = \"" url "\""
        if (saving)
            print "http_headers = { Authorization = \"Bearer " token "\" }"
    }
}
