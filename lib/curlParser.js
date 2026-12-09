/**
 * Tokenizer and parser for Chrome/Firefox "Copy as cURL" strings.
 * Handles POSIX quotes, double quotes, and Bash ANSI-C ($'...') quoting.
 */

const ANSI_C_ESCAPES = {
    'n': '\n',
    'r': '\r',
    't': '\t',
    '\\': '\\',
    '\'': '\'',
    '"': '"',
};

/**
 * Split a shell curl command into an argv array, handling $'...' ANSI-C quotes.
 * @param {string} raw
 * @returns {string[]}
 */
export function tokenizeCurl(raw) {
    if (!raw || typeof raw !== 'string') {
        return [];
    }
    const normalized = raw.replace(/\\\r?\n/g, ' ').trim();
    const tokens = [];
    let current = '';
    let hasToken = false;
    let i = 0;

    while (i < normalized.length) {
        const ch = normalized[i];

        if (/\s/.test(ch)) {
            if (hasToken) {
                tokens.push(current);
                current = '';
                hasToken = false;
            }
            i += 1;
            continue;
        }

        hasToken = true;

        if (ch === '$' && normalized[i + 1] === '\'') {
            i += 2;
            while (i < normalized.length && normalized[i] !== '\'') {
                if (normalized[i] === '\\' && i + 1 < normalized.length) {
                    const next = normalized[i + 1];
                    current += ANSI_C_ESCAPES[next] ?? next;
                    i += 2;
                } else {
                    current += normalized[i];
                    i += 1;
                }
            }
            i += 1;
            continue;
        }

        if (ch === '\'') {
            i += 1;
            while (i < normalized.length && normalized[i] !== '\'') {
                current += normalized[i];
                i += 1;
            }
            i += 1;
            continue;
        }

        if (ch === '"') {
            i += 1;
            while (i < normalized.length && normalized[i] !== '"') {
                if (normalized[i] === '\\' && i + 1 < normalized.length) {
                    const next = normalized[i + 1];
                    current += (next === '"' || next === '\\' || next === '$') ? next : `\\${next}`;
                    i += 2;
                } else {
                    current += normalized[i];
                    i += 1;
                }
            }
            i += 1;
            continue;
        }

        if (ch === '\\' && i + 1 < normalized.length) {
            current += normalized[i + 1];
            i += 2;
            continue;
        }

        current += ch;
        i += 1;
    }

    if (hasToken) {
        tokens.push(current);
    }

    return tokens;
}

/**
 * Extract URL, headers, and request body from a tokenized curl command.
 * @param {string[]} tokens
 * @returns {{url: string, headers: Record<string, string>, data: string}|null}
 */
function extractCurlParts(tokens) {
    if (tokens.length === 0 || tokens[0] !== 'curl') {
        return null;
    }

    let url = '';
    const headers = {};
    let data = '';

    for (let i = 1; i < tokens.length; i += 1) {
        const arg = tokens[i];
        if ((arg === '--url' || arg === '-X' || arg === '--request') && i + 1 < tokens.length) {
            if (arg === '--url') {
                url = tokens[i + 1];
            }
            i += 1;
        } else if ((arg === '-H' || arg === '--header') && i + 1 < tokens.length) {
            const headerLine = tokens[i + 1];
            const colonIdx = headerLine.indexOf(':');
            if (colonIdx > 0) {
                const name = headerLine.slice(0, colonIdx).trim().toLowerCase();
                const value = headerLine.slice(colonIdx + 1).trim();
                headers[name] = value;
            }
            i += 1;
        } else if ((arg === '-b' || arg === '--cookie') && i + 1 < tokens.length) {
            i += 1;
        } else if (
            (arg === '--data-raw' || arg === '--data' || arg === '--data-binary' || arg === '-d') &&
            i + 1 < tokens.length
        ) {
            data = tokens[i + 1];
            i += 1;
        } else if (!arg.startsWith('-') && /^https?:\/\//i.test(arg)) {
            url = arg;
        }
    }

    return { url, headers, data };
}

/**
 * Parse the user's pasted Profile cURL (getSubscriptionProfileFiltered/<SID>/).
 * @param {string} curlString
 */
export function parseProfileCurl(curlString) {
    const tokens = tokenizeCurl(curlString);
    const parts = extractCurlParts(tokens);
    if (!parts || !parts.url) {
        return { ok: false, detail: 'Profile cURL is empty or invalid.' };
    }

    if (parts.url.includes('/remained')) {
        return {
            ok: false,
            detail: 'Wrong request copied (/remained). Copy getSubscriptionProfileFiltered instead.',
        };
    }

    if (!parts.url.includes('getSubscriptionProfileFiltered')) {
        return {
            ok: false,
            detail: 'Profile URL must be getSubscriptionProfileFiltered/<SID>/.',
        };
    }

    const authHeader = parts.headers['authorization'] ?? '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match || !match[1].trim()) {
        return {
            ok: false,
            detail: 'Missing Authorization: Bearer token in Profile cURL.',
        };
    }

    return {
        ok: true,
        url: parts.url,
        bearerToken: match[1].trim(),
    };
}

/**
 * Parse the user's optional Refresh cURL (POST /api/token/refresh/).
 * @param {string} curlString
 */
export function parseRefreshCurl(curlString) {
    if (!curlString || !curlString.trim()) {
        return { ok: false, configured: false };
    }

    const tokens = tokenizeCurl(curlString);
    const parts = extractCurlParts(tokens);
    if (!parts || !parts.url) {
        return {
            ok: false,
            configured: true,
            detail: 'Refresh cURL is invalid (expected a curl command).',
        };
    }

    if (!parts.data) {
        return {
            ok: false,
            configured: true,
            detail: 'Refresh cURL is missing its JSON body.',
        };
    }

    let payload;
    try {
        payload = JSON.parse(parts.data);
    } catch (_e) {
        return {
            ok: false,
            configured: true,
            detail: 'Refresh cURL body is not valid JSON.',
        };
    }

    if (!payload || typeof payload.refresh !== 'string' || !payload.refresh.trim()) {
        return {
            ok: false,
            configured: true,
            detail: 'Refresh cURL JSON is missing the "refresh" token.',
        };
    }

    return {
        ok: true,
        configured: true,
        url: parts.url,
        refreshToken: payload.refresh.trim(),
        fiscalId: payload.fiscal_id ? String(payload.fiscal_id) : '',
        channelType: payload.channel_type ? String(payload.channel_type) : 'pwa',
    };
}
