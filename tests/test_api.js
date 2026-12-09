import GLib from 'gi://GLib';

import {parseProfileCurl, parseRefreshCurl} from '../lib/curlParser.js';
import {
    ErrorKind,
    decodeJwtExp,
    isJwtExpired,
    splitCurlHttpOutput,
    classifyCurlFailure,
    classifyRefreshResponse,
    parseProfileResponse,
    formatPanelError,
    isRetryableError,
} from '../lib/shatelApi.js';

function assert(cond, msg) {
    if (!cond) {
        throw new Error(`Assertion failed: ${msg}`);
    }
}

function makeFakeJwt(payloadObj) {
    const b64url = (obj) => {
        const bytes = new TextEncoder().encode(JSON.stringify(obj));
        return GLib.base64_encode(bytes)
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/, '');
    };
    return `${b64url({typ: 'JWT', alg: 'HS256'})}.${b64url(payloadObj)}.sig`;
}

// 1. parseProfileCurl
const sampleProfileCurl = `curl --url 'https://app.shatelmobile.ir/getSubscriptionProfileFiltered/SID123_TS456_0/' \\
  -H 'Accept: application/json, text/plain, */*' \\
  -H 'Authorization: Bearer my.jwt.token' \\
  --data-raw $'------WebKitFormBoundary\\r\\nContent-Disposition: form-data; name="pack"\\r\\n\\r\\ntrue\\r\\n------WebKitFormBoundary--\\r\\n'`;

const profOk = parseProfileCurl(sampleProfileCurl);
assert(profOk.ok === true, 'sampleProfileCurl should parse');
assert(profOk.url === 'https://app.shatelmobile.ir/getSubscriptionProfileFiltered/SID123_TS456_0/', 'profile URL mismatch');
assert(profOk.bearerToken === 'my.jwt.token', 'bearerToken mismatch');

const profRemained = parseProfileCurl("curl 'https://my.shatelmobile.ir/remained?tab=internet&_rsc=abc'");
assert(!profRemained.ok && profRemained.detail.includes('/remained'), 'remained URL should give specific error');

const profNoAuth = parseProfileCurl("curl 'https://app.shatelmobile.ir/getSubscriptionProfileFiltered/SID1/'");
assert(!profNoAuth.ok && profNoAuth.detail.includes('Bearer'), 'missing Bearer should fail');

// 2. parseRefreshCurl
assert(parseRefreshCurl('').configured === false, 'empty refresh curl should be unconfigured');
const sampleRefreshCurl = `curl 'https://app.shatelmobile.ir/api/token/refresh/' \\
  -H 'Content-Type: application/json' \\
  --data-raw '{"refresh":"ref.jwt.tok","fiscal_id":"09120000000","channel_type":"pwa"}'`;
const refOk = parseRefreshCurl(sampleRefreshCurl);
assert(refOk.ok === true, 'sampleRefreshCurl should parse');
assert(refOk.url === 'https://app.shatelmobile.ir/api/token/refresh/', 'refresh URL mismatch');
assert(refOk.refreshToken === 'ref.jwt.tok', 'refreshToken mismatch');
assert(refOk.fiscalId === '09120000000', 'fiscalId mismatch');

// 3. JWT exp & expiry checks
const jwtValid = makeFakeJwt({exp: 2000000000});
const jwtExpired = makeFakeJwt({exp: 1700000000});
assert(decodeJwtExp(jwtValid) === 2000000000, 'decodeJwtExp mismatch');
assert(isJwtExpired(jwtValid, 1999990000) === false, 'future JWT should not be expired');
assert(isJwtExpired(jwtExpired, 1800000000) === true, 'past JWT should be expired');

// 4. splitCurlHttpOutput
const split = splitCurlHttpOutput('{"hello":1}\n200\n');
assert(split.statusCode === 200 && split.bodyText === '{"hello":1}', 'splitCurlHttpOutput mismatch');

// 5. classifyCurlFailure
assert(classifyCurlFailure(28).errorKind === ErrorKind.TIMEOUT, 'exit 28 should be TIMEOUT');
assert(classifyCurlFailure(6).errorKind === ErrorKind.NETWORK, 'exit 6 should be NETWORK');
assert(classifyCurlFailure(7).errorKind === ErrorKind.NETWORK, 'exit 7 should be NETWORK');

// 6. classifyRefreshResponse
const refGood = classifyRefreshResponse(200, '{"access":"new_acc","refresh":"new_ref"}');
assert(refGood.ok && refGood.access === 'new_acc' && refGood.refresh === 'new_ref', 'refresh 200 failed');
assert(classifyRefreshResponse(401, '{"code":"token_not_valid"}').errorKind === ErrorKind.RELOGIN, 'refresh 401 should be RELOGIN');
assert(classifyRefreshResponse(404, 'Not Found').errorKind === ErrorKind.API_CHANGED, 'refresh 404 should be API_CHANGED');
assert(classifyRefreshResponse(502, 'Bad Gateway').errorKind === ErrorKind.TRANSIENT, 'refresh 502 should be TRANSIENT');

// 7. parseProfileResponse
const validBody = JSON.stringify({
    data: {
        internet_packages: {
            child: [{expire: '1405/9/23'}],
            internet_value: 14674,
            total_internet_value: 14674,
        },
        padding: 'x'.repeat(5000), // > 4096 bytes
    },
    error: false,
});
const parsedGood = parseProfileResponse(200, validBody);
assert(parsedGood.ok === true, 'valid profile response should succeed');
assert(parsedGood.formattedValue === '14.33 GB', `expected 14.33 GB, got ${parsedGood.formattedValue}`);
assert(parsedGood.expireDate === '1405/9/23', 'expireDate mismatch');

const parsedMb = parseProfileResponse(200, JSON.stringify({
    data: {internet_packages: {total_internet_value: 512, child: []}},
    error: false,
}));
assert(parsedMb.ok && parsedMb.formattedValue === '512 MB', 'MB formatting failed');

assert(parseProfileResponse(401, '{}').errorKind === ErrorKind.AUTH_EXPIRED, '401 should be AUTH_EXPIRED');
assert(parseProfileResponse(403, '{}').errorKind === ErrorKind.RELOGIN, '403 should be RELOGIN');
assert(parseProfileResponse(404, '{}').errorKind === ErrorKind.API_CHANGED, '404 should be API_CHANGED');
assert(parseProfileResponse(503, '{}').errorKind === ErrorKind.TRANSIENT, '503 should be TRANSIENT');
assert(parseProfileResponse(200, '<html>error</html>').errorKind === ErrorKind.API_CHANGED, 'HTML 200 should be API_CHANGED');
assert(parseProfileResponse(200, '{"data":{},"error":false}').errorKind === ErrorKind.API_CHANGED, 'missing internet_packages should be API_CHANGED');

// 8. formatPanelError & isRetryableError
assert(formatPanelError(ErrorKind.TIMEOUT) === '📡  Timeout', 'panel timeout text');
assert(formatPanelError(ErrorKind.RELOGIN) === '📡  Re-login required', 'panel relogin text');
assert(formatPanelError(ErrorKind.API_CHANGED) === '📡  API changed!', 'panel api changed text');
assert(isRetryableError(ErrorKind.TIMEOUT) === true, 'TIMEOUT should retry');
assert(isRetryableError(ErrorKind.RELOGIN) === false, 'RELOGIN should not retry');
assert(isRetryableError(ErrorKind.API_CHANGED) === false, 'API_CHANGED should not retry');

print('ALL GJS API TESTS PASSED');
