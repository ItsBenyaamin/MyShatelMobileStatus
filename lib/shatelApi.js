import GLib from 'gi://GLib';

export const ErrorKind = Object.freeze({
    CONFIG: 'CONFIG',
    TIMEOUT: 'TIMEOUT',
    NETWORK: 'NETWORK',
    TRANSIENT: 'TRANSIENT',
    AUTH_EXPIRED: 'AUTH_EXPIRED',
    RELOGIN: 'RELOGIN',
    API_CHANGED: 'API_CHANGED',
});

/**
 * Decode the numeric `exp` claim from a JWT without verifying signature.
 * @param {string} token
 * @returns {number|null}
 */
export function decodeJwtExp(token) {
    if (!token || typeof token !== 'string') {
        return null;
    }
    const parts = token.trim().split('.');
    if (parts.length !== 3) {
        return null;
    }

    try {
        let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4 !== 0) {
            b64 += '=';
        }
        const bytes = GLib.base64_decode(b64);
        const text = new TextDecoder().decode(bytes);
        const payload = JSON.parse(text);
        return typeof payload.exp === 'number' ? payload.exp : null;
    } catch (_e) {
        return null;
    }
}

/**
 * Return true if the JWT has an `exp` claim within `skewSeconds` of `nowSeconds`.
 * @param {string} token
 * @param {number} [nowSeconds]
 * @param {number} [skewSeconds]
 * @returns {boolean}
 */
export function isJwtExpired(token, nowSeconds = Math.floor(Date.now() / 1000), skewSeconds = 60) {
    const exp = decodeJwtExp(token);
    if (exp === null) {
        return false;
    }
    return exp <= nowSeconds + skewSeconds;
}

/**
 * Split stdout produced with curl `-w "\n%{http_code}"` into { statusCode, bodyText }.
 * @param {string} rawOutput
 * @returns {{statusCode: number, bodyText: string}}
 */
export function splitCurlHttpOutput(rawOutput) {
    const trimmed = (rawOutput ?? '').replace(/\r?\n$/, '');
    const lastNewline = trimmed.lastIndexOf('\n');
    if (lastNewline === -1) {
        const maybeCode = Number.parseInt(trimmed, 10);
        if (!Number.isNaN(maybeCode) && trimmed.length === 3) {
            return { statusCode: maybeCode, bodyText: '' };
        }
        return { statusCode: 0, bodyText: rawOutput ?? '' };
    }

    const codeStr = trimmed.slice(lastNewline + 1).trim();
    const statusCode = Number.parseInt(codeStr, 10);
    if (Number.isNaN(statusCode)) {
        return { statusCode: 0, bodyText: rawOutput ?? '' };
    }
    return {
        statusCode,
        bodyText: trimmed.slice(0, lastNewline),
    };
}

/**
 * Classify a non-zero curl process exit code into TIMEOUT or NETWORK.
 * @param {number} exitCode
 * @param {string} [stderrText]
 */
export function classifyCurlFailure(exitCode, stderrText = '') {
    if (exitCode === 28) {
        return {
            ok: false,
            errorKind: ErrorKind.TIMEOUT,
            detail: 'Request timed out (check VPN or network connection).',
        };
    }
    if (exitCode === 6) {
        return {
            ok: false,
            errorKind: ErrorKind.NETWORK,
            detail: 'DNS lookup failed (check internet connection).',
        };
    }
    if (exitCode === 7) {
        return {
            ok: false,
            errorKind: ErrorKind.NETWORK,
            detail: 'Cannot connect to ShatelMobile server.',
        };
    }
    const hint = stderrText.trim() ? `: ${stderrText.trim().split('\n')[0]}` : '';
    return {
        ok: false,
        errorKind: ErrorKind.NETWORK,
        detail: `Network error (curl exit ${exitCode})${hint}`,
    };
}

/**
 * Parse and classify the response from POST /api/token/refresh/.
 * @param {number} statusCode
 * @param {string} bodyText
 */
export function classifyRefreshResponse(statusCode, bodyText) {
    if (statusCode === 400 || statusCode === 401 || statusCode === 403) {
        return {
            ok: false,
            errorKind: ErrorKind.RELOGIN,
            detail: `Refresh token expired or revoked (HTTP ${statusCode}). Re-login and update cURL.`,
        };
    }
    if (statusCode === 429 || statusCode >= 500) {
        return {
            ok: false,
            errorKind: ErrorKind.TRANSIENT,
            detail: `ShatelMobile auth server error (HTTP ${statusCode}).`,
        };
    }
    if (statusCode !== 200) {
        return {
            ok: false,
            errorKind: ErrorKind.API_CHANGED,
            detail: `Refresh endpoint changed or unavailable (HTTP ${statusCode}).`,
        };
    }

    let json;
    try {
        json = JSON.parse(bodyText);
    } catch (_e) {
        return {
            ok: false,
            errorKind: ErrorKind.API_CHANGED,
            detail: 'Refresh API returned non-JSON response.',
        };
    }

    if (!json || typeof json.access !== 'string' || !json.access.trim()) {
        return {
            ok: false,
            errorKind: ErrorKind.API_CHANGED,
            detail: 'Refresh API schema changed: missing "access" token.',
        };
    }

    return {
        ok: true,
        access: json.access.trim(),
        refresh: (typeof json.refresh === 'string' && json.refresh.trim()) ? json.refresh.trim() : null,
    };
}

/**
 * Format remaining MB into GB (>= 1024 MB) or MB.
 * @param {number} mb
 * @returns {string}
 */
export function formatTrafficMb(mb) {
    if (mb >= 1024) {
        return `${(mb / 1024).toFixed(2)} GB`;
    }
    return `${Math.round(mb)} MB`;
}

/**
 * Parse and classify the response from POST /getSubscriptionProfileFiltered/<SID>/.
 * @param {number} statusCode
 * @param {string} bodyText
 */
export function parseProfileResponse(statusCode, bodyText) {
    if (statusCode === 401) {
        return {
            ok: false,
            errorKind: ErrorKind.AUTH_EXPIRED,
            detail: 'Access token expired (HTTP 401).',
        };
    }
    if (statusCode === 403) {
        return {
            ok: false,
            errorKind: ErrorKind.RELOGIN,
            detail: 'Session rejected (HTTP 403). Re-login and update cURL.',
        };
    }
    if (statusCode === 429 || statusCode >= 500) {
        return {
            ok: false,
            errorKind: ErrorKind.TRANSIENT,
            detail: `ShatelMobile server error (HTTP ${statusCode}).`,
        };
    }
    if (statusCode !== 200) {
        return {
            ok: false,
            errorKind: ErrorKind.API_CHANGED,
            detail: `Profile API changed or unavailable (HTTP ${statusCode}).`,
        };
    }

    let json;
    try {
        json = JSON.parse(bodyText);
    } catch (_e) {
        return {
            ok: false,
            errorKind: ErrorKind.API_CHANGED,
            detail: 'Profile API returned non-JSON response (possible API update).',
        };
    }

    if (!json || json.error === true) {
        return {
            ok: false,
            errorKind: ErrorKind.API_CHANGED,
            detail: 'Profile API returned error flag in JSON payload.',
        };
    }

    const pkgs = json.data?.internet_packages;
    if (!pkgs || typeof pkgs !== 'object') {
        return {
            ok: false,
            errorKind: ErrorKind.API_CHANGED,
            detail: 'API schema changed: missing data.internet_packages.',
        };
    }

    const rawMb = pkgs.total_internet_value ?? pkgs.internet_value;
    if (typeof rawMb !== 'number' || Number.isNaN(rawMb)) {
        return {
            ok: false,
            errorKind: ErrorKind.API_CHANGED,
            detail: 'API schema changed: missing numeric internet_value.',
        };
    }

    const expireDate =
        pkgs.child?.[0]?.expire ??
        json.data?.all_internet_packages?.[0]?.expire ??
        '';

    return {
        ok: true,
        remainedMb: rawMb,
        formattedValue: formatTrafficMb(rawMb),
        expireDate: String(expireDate),
    };
}

/**
 * Short panel label text for each ErrorKind.
 * @param {string} errorKind
 * @returns {string}
 */
export function formatPanelError(errorKind) {
    switch (errorKind) {
        case ErrorKind.CONFIG:
            return '📡  Setup needed';
        case ErrorKind.TIMEOUT:
            return '📡  Timeout';
        case ErrorKind.NETWORK:
            return '📡  Network error';
        case ErrorKind.TRANSIENT:
            return '📡  Server error';
        case ErrorKind.AUTH_EXPIRED:
        case ErrorKind.RELOGIN:
            return '📡  Re-login required';
        case ErrorKind.API_CHANGED:
            return '📡  API changed!';
        default:
            return '📡  Error!';
    }
}

/**
 * Return true if this error kind is transient and worth automatic retry.
 * @param {string} errorKind
 * @returns {boolean}
 */
export function isRetryableError(errorKind) {
    return (
        errorKind === ErrorKind.TIMEOUT ||
        errorKind === ErrorKind.NETWORK ||
        errorKind === ErrorKind.TRANSIENT
    );
}
