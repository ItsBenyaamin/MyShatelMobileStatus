import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {parseProfileCurl, parseRefreshCurl} from './lib/curlParser.js';
import {
    ErrorKind,
    isJwtExpired,
    splitCurlHttpOutput,
    classifyCurlFailure,
    classifyRefreshResponse,
    parseProfileResponse,
    formatPanelError,
    isRetryableError,
} from './lib/shatelApi.js';

const REQUEST_TIMEOUT_SECONDS = '15';

function _runCurl(argv, callback) {
    let proc;
    try {
        proc = Gio.Subprocess.new(
            argv,
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
        );
    } catch (e) {
        logError(e);
        callback({
            ok: false,
            errorKind: ErrorKind.NETWORK,
            detail: `Failed to run curl: ${e.message}`,
        });
        return;
    }

    proc.communicate_utf8_async(null, null, (subproc, res) => {
        try {
            const [, stdout, stderr] = subproc.communicate_utf8_finish(res);
            const exitCode = subproc.get_if_exited() ? subproc.get_exit_status() : -1;
            if (exitCode !== 0) {
                callback(classifyCurlFailure(exitCode, stderr ?? ''));
                return;
            }
            const {statusCode, bodyText} = splitCurlHttpOutput(stdout ?? '');
            callback({ok: true, statusCode, bodyText});
        } catch (e) {
            logError(e);
            callback({
                ok: false,
                errorKind: ErrorKind.NETWORK,
                detail: `curl communication error: ${e.message}`,
            });
        }
    });
}

export default class MyShatelMobileStatus extends Extension {
    _formatTimestamp() {
        const now = GLib.DateTime.new_now_local();
        return now ? now.format('%H:%M') : '';
    }

    _getDisplayLabel() {
        if (!this._lastRemainedValue) {
            return '📡  Loading...';
        }
        let labelValue = `📡  ${this._lastRemainedValue}`;
        if (this._shouldShowExpireAt && this._lastExpireDate) {
            labelValue = `${labelValue} - ${this._lastExpireDate}`;
        }
        return labelValue;
    }

    _setStatusDetail(text) {
        this._lastStatusDetail = text;
        if (this._statusMenuItem) {
            this._statusMenuItem.label.set_text(text);
        }
    }

    _addMenuActions() {
        this._indicator.menu.removeAll();

        this._statusMenuItem = new PopupMenu.PopupMenuItem(
            this._lastStatusDetail || 'Status: Initializing...',
            {reactive: false, can_focus: false}
        );
        this._indicator.menu.addMenuItem(this._statusMenuItem);
        this._indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const refreshItem = new PopupMenu.PopupMenuItem('🔄 Refresh Status');
        refreshItem.connect('activate', () => {
            if (this._label) {
                this._label.set_text('📡  Loading...');
            }
            this._setStatusDetail('Status: Refreshing...');
            this._updateLabel();
        });
        this._indicator.menu.addMenuItem(refreshItem);

        const openWebsiteItem = new PopupMenu.PopupMenuItem('🌐 Open My Shatel Website');
        openWebsiteItem.connect('activate', () => {
            const websiteUrl = 'https://my.shatelmobile.ir/';
            const workspace = global.workspace_manager.get_active_workspace().index();
            Gio.AppInfo.launch_default_for_uri(
                websiteUrl,
                global.create_app_launch_context(0, workspace)
            );
        });
        this._indicator.menu.addMenuItem(openWebsiteItem);

        const settingsItem = new PopupMenu.PopupMenuItem('⚙️ Settings');
        settingsItem.connect('activate', () => {
            const extensionObject = Extension.lookupByUUID(this.uuid);
            extensionObject.openPreferences();
        });
        this._indicator.menu.addMenuItem(settingsItem);
    }

    _rebuildIndicator(initialText) {
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
        this._indicator = new PanelMenu.Button(0.5, this.metadata.name, false);
        this._label = new St.Label({
            text: initialText,
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: true,
        });
        this._indicator.add_child(this._label);
        this._addMenuActions();
        this._indicator.menu.setSourceAlignment(0.5);

        Main.panel.addToStatusArea(
            this.uuid,
            this._indicator,
            this.settings.get_int('indicator-index'),
            this.settings.get_string('indicator-position')
        );
    }

    _refreshTokens(refreshCfg, callback) {
        const activeRefreshToken =
            this.settings.get_string('refresh-token').trim() || refreshCfg.refreshToken;

        if (isJwtExpired(activeRefreshToken)) {
            callback({
                ok: false,
                errorKind: ErrorKind.RELOGIN,
                detail: '30-day refresh token expired. Re-login and update Refresh cURL.',
            });
            return;
        }

        const bodyObj = {
            refresh: activeRefreshToken,
            channel_type: refreshCfg.channelType || 'pwa',
        };
        if (refreshCfg.fiscalId) {
            bodyObj.fiscal_id = refreshCfg.fiscalId;
        }

        const argv = [
            'curl', '-sS', '--max-time', REQUEST_TIMEOUT_SECONDS,
            '-w', '\n%{http_code}',
            '-X', 'POST',
            '-H', 'Accept: application/json, text/plain, */*',
            '-H', 'Content-Type: application/json',
            '-H', 'Origin: https://my.shatelmobile.ir',
            '-H', 'Referer: https://my.shatelmobile.ir/',
            '--data-raw', JSON.stringify(bodyObj),
            refreshCfg.url,
        ];

        _runCurl(argv, (res) => {
            if (!res.ok) {
                callback(res);
                return;
            }
            const parsed = classifyRefreshResponse(res.statusCode, res.bodyText);
            if (!parsed.ok) {
                callback(parsed);
                return;
            }
            this.settings.set_string('access-token', parsed.access);
            if (parsed.refresh) {
                this.settings.set_string('refresh-token', parsed.refresh);
            }
            callback({ok: true, access: parsed.access});
        });
    }

    _callProfile(profileUrl, accessToken, callback) {
        const argv = [
            'curl', '-sS', '--max-time', REQUEST_TIMEOUT_SECONDS,
            '-w', '\n%{http_code}',
            '-X', 'POST',
            '-H', 'Accept: application/json, text/plain, */*',
            '-H', `Authorization: Bearer ${accessToken}`,
            '-H', 'Origin: https://my.shatelmobile.ir',
            '-H', 'Referer: https://my.shatelmobile.ir/',
            '-F', 'selfcareMode=true',
            '-F', 'pack=true',
            '-F', 'bonus=true',
            '-F', 'balance=true',
            profileUrl,
        ];

        _runCurl(argv, (res) => {
            if (!res.ok) {
                callback(res);
                return;
            }
            callback(parseProfileResponse(res.statusCode, res.bodyText));
        });
    }

    _fetchStatus(callback) {
        const profileCfg = parseProfileCurl(this._curlString);
        if (!profileCfg.ok) {
            callback({
                ok: false,
                errorKind: ErrorKind.CONFIG,
                detail: profileCfg.detail,
            });
            return;
        }

        const refreshCfg = parseRefreshCurl(this._refreshCurlString);
        if (refreshCfg.configured && !refreshCfg.ok) {
            callback({
                ok: false,
                errorKind: ErrorKind.CONFIG,
                detail: refreshCfg.detail,
            });
            return;
        }

        const storedAccess = this.settings.get_string('access-token').trim();
        const activeAccess = storedAccess || profileCfg.bearerToken;

        const runWithToken = (token, allowRefreshOn401) => {
            this._callProfile(profileCfg.url, token, (result) => {
                if (result.ok) {
                    callback(result);
                    return;
                }
                if (result.errorKind === ErrorKind.AUTH_EXPIRED) {
                    if (allowRefreshOn401 && refreshCfg.ok) {
                        this._refreshTokens(refreshCfg, (refRes) => {
                            if (!refRes.ok) {
                                callback(refRes);
                                return;
                            }
                            runWithToken(refRes.access, false);
                        });
                        return;
                    }
                    callback({
                        ok: false,
                        errorKind: ErrorKind.RELOGIN,
                        detail: refreshCfg.ok
                            ? 'Session rejected after refresh. Re-login and update cURL.'
                            : 'Access token expired (24h). Add Refresh cURL or re-login.',
                    });
                    return;
                }
                callback(result);
            });
        };

        if (isJwtExpired(activeAccess)) {
            if (!refreshCfg.ok) {
                callback({
                    ok: false,
                    errorKind: ErrorKind.RELOGIN,
                    detail: 'Access token expired (24h). Add Refresh cURL or re-login.',
                });
                return;
            }
            this._refreshTokens(refreshCfg, (refRes) => {
                if (!refRes.ok) {
                    callback(refRes);
                    return;
                }
                runWithToken(refRes.access, false);
            });
            return;
        }

        runWithToken(activeAccess, true);
    }

    _clearRetryTimeout() {
        if (this._retryTimeoutId) {
            GLib.Source.remove(this._retryTimeoutId);
            this._retryTimeoutId = null;
        }
    }

    _updateLabel(retries = 3) {
        this._clearRetryTimeout();
        const generation = this._fetchGeneration;

        const attempt = (remainingTries) => {
            this._fetchStatus((result) => {
                if (generation !== this._fetchGeneration || !this._label) {
                    return;
                }
                if (result.ok) {
                    this._lastRemainedValue = result.formattedValue;
                    this._lastExpireDate = result.expireDate;
                    this._label.set_text(this._getDisplayLabel());
                    this._setStatusDetail(`Status: OK (updated ${this._formatTimestamp()})`);
                    return;
                }

                if (isRetryableError(result.errorKind) && remainingTries > 0) {
                    this._label.set_text('📡  Failed, retrying...');
                    this._setStatusDetail(`Status: ${result.detail} (retrying...)`);
                    this._retryTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                        this._retryTimeoutId = null;
                        attempt(remainingTries - 1);
                        return GLib.SOURCE_REMOVE;
                    });
                    return;
                }

                this._label.set_text(formatPanelError(result.errorKind));
                this._setStatusDetail(`Status: ${result.detail} (${this._formatTimestamp()})`);
            });
        };

        attempt(retries);
    }

    _newInterval() {
        if (this._intervalId) {
            GLib.Source.remove(this._intervalId);
            this._intervalId = null;
        }
        const duration = this._intervalDuration * 60;
        this._intervalId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, duration, () => {
            this._updateLabel();
            return GLib.SOURCE_CONTINUE;
        });
    }

    enable() {
        this.settings = this.getSettings();
        this._lastRemainedValue = '';
        this._lastExpireDate = '';
        this._lastStatusDetail = 'Status: Initializing...';
        this._fetchGeneration = 0;
        this._retryTimeoutId = null;
        this._intervalId = null;

        this._intervalDuration = this.settings.get_int('interval-duration');
        this._shouldShowExpireAt = this.settings.get_boolean('should-show-expire');
        this._curlString = this.settings.get_string('curl-string');
        this._refreshCurlString = this.settings.get_string('refresh-curl-string');

        // Seed stored tokens if empty and valid cURL is already saved
        if (!this.settings.get_string('access-token').trim()) {
            const parsed = parseProfileCurl(this._curlString);
            if (parsed.ok) {
                this.settings.set_string('access-token', parsed.bearerToken);
            }
        }
        if (!this.settings.get_string('refresh-token').trim()) {
            const parsedRef = parseRefreshCurl(this._refreshCurlString);
            if (parsedRef.ok) {
                this.settings.set_string('refresh-token', parsedRef.refreshToken);
            }
        }

        this._rebuildIndicator('📡  Loading...');
        this._updateLabel();
        this._newInterval();

        this._settingsSignals = [
            this.settings.connect('changed::should-show-expire', () => {
                this._shouldShowExpireAt = this.settings.get_boolean('should-show-expire');
                if (this._label && this._lastRemainedValue) {
                    this._label.set_text(this._getDisplayLabel());
                }
            }),
            this.settings.connect('changed::interval-duration', () => {
                this._intervalDuration = this.settings.get_int('interval-duration');
                this._newInterval();
            }),
            this.settings.connect('changed::indicator-position', () => {
                this._rebuildIndicator(this._getDisplayLabel());
            }),
            this.settings.connect('changed::indicator-index', () => {
                this._rebuildIndicator(this._getDisplayLabel());
            }),
            this.settings.connect('changed::curl-string', () => {
                this._curlString = this.settings.get_string('curl-string');
                const parsed = parseProfileCurl(this._curlString);
                this.settings.set_string('access-token', parsed.ok ? parsed.bearerToken : '');
                this._fetchGeneration += 1;
                if (this._label) {
                    this._label.set_text('📡  Loading...');
                }
                this._updateLabel();
            }),
            this.settings.connect('changed::refresh-curl-string', () => {
                this._refreshCurlString = this.settings.get_string('refresh-curl-string');
                const parsedRef = parseRefreshCurl(this._refreshCurlString);
                this.settings.set_string('refresh-token', parsedRef.ok ? parsedRef.refreshToken : '');
                this._fetchGeneration += 1;
                if (this._label) {
                    this._label.set_text('📡  Loading...');
                }
                this._updateLabel();
            }),
        ];
    }

    disable() {
        this._fetchGeneration += 1;
        this._clearRetryTimeout();

        if (this._intervalId) {
            GLib.Source.remove(this._intervalId);
            this._intervalId = null;
        }

        if (this._settingsSignals && this.settings) {
            for (const id of this._settingsSignals) {
                this.settings.disconnect(id);
            }
            this._settingsSignals = null;
        }

        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }

        this._label = null;
        this._statusMenuItem = null;
        this.settings = null;
    }
}
