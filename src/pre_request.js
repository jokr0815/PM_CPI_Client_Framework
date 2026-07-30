// CPI Integration Client Framework - Pre Request Script
/**
 * Manages:
 * - OAuth token handling
 * - Full request snapshot queue
 * - Idempotency via execution_history
 * - Retry processing
 * - Error logging
 * - Mutex protection against rapid duplicate execution
 * - Postman variable substitution in URL and body
 * - Generated message GUID, SAP GUID, and timestamp variables
 * - Canonical payload MD5 hashing with configurable dynamic-field masking
 * - Duplicate suppression for successful and pending payloads
 * - Manual cancellation of retry messages
 * - Forced delivery mode that bypasses quality-of-service checks
 * - OAuth token caching, expiry handling, and diagnostics
 * - Retry counters and queue-size tracking
 * - CPI and ERP monitoring links
 * - Postman success, failure, and skipped test results
 */
console.log('=========================================== EXECUTION STARTED ===========================================')
let guid = pm.variables.replaceIn('{{$guid}}');
let sapGuid = guid.replace(/-/g, '').toUpperCase();
let moment = require('moment');
let CryptoJS = require('crypto-js');
const historyKey = 'execution_history';
const queueKey = 'pending_messages';
const lockKey = 'execution_lock_timestamp';
const lockTimeout = 2000;
const manualCancelMsgId = String(pm.environment.get('manual_cancel_msgid') || '').trim();
const manualForcedSent = String(pm.environment.get('manual_forced_sent') || '').trim().toLowerCase() === 'true';
const logLevel = pm.environment.get('pm_log_level') || 'history';
const verboseLogging = logLevel.toLowerCase() === 'verbose';
const HISTORY_TYPE = {
    SUCCESS: 'SUCCESS',
    RETRY: 'RETRY',
    ERROR: 'ERROR',
    CANCELLED: 'CANCELLED',
    SKIPPED: 'SKIPPED'
};
let timestamp = moment.utc().format('YYYY-MM-DDTHH:mm:ss.SSS') + 'Z';
pm.variables.set('my_guid', guid);
pm.variables.set('sap_guid', sapGuid);
pm.variables.set('ts', timestamp);
let body = pm.request.body && pm.request.body.raw ? pm.variables.replaceIn(pm.request.body.raw) : '';
let md5 = normalizeMd5(body);
/* ============================================================ LOCK ============================================================ */
function releaseLock() {
    pm.environment.unset(lockKey);
}
let now = Date.now();
let lastLock = parseInt(pm.environment.get(lockKey) || '0', 10);
if (now - lastLock < lockTimeout) {
    console.warn('[LOCK] Rapid execution blocked.');
    if (pm.execution && pm.execution.skipRequest) {
        pm.execution.skipRequest();
    }
    return;
}
pm.environment.set(lockKey, now);
/* ============================================================ HISTORY ============================================================ */
function getHistory() {
    let raw = pm.environment.get(historyKey);
    if (!raw) return [];
    try {
        return JSON.parse(raw);
    } catch (e) {
        console.error('[HISTORY] Invalid JSON, resetting.');
        return [];
    }
}
function saveHistory(history) {
    pm.environment.set(historyKey, JSON.stringify(history));
}
function addHistory(entry) {
    let history = getHistory();
    history.push(entry);
    saveHistory(history);
    return history;
}
function pad(str, len) {
    str = String(str || '');
    return str.length >= len ? str.substring(0, len) : str + ' '.repeat(len - str.length);
}

function printHistory() {
    let rows = getHistory();

    if (!rows || rows.length === 0) return;

    let wStatus = 21;
    let wTime = 24;
    let wGuid = 38;
    let wHash = 34;
    let wDescription = 100;

    let topBorder = `┌${'─'.repeat(wStatus)}┬${'─'.repeat(wTime)}┬${'─'.repeat(wGuid)}┬${'─'.repeat(wHash)}┬${'─'.repeat(wDescription)}┐`;
    let midBorder = `├${'─'.repeat(wStatus)}┼${'─'.repeat(wTime)}┼${'─'.repeat(wGuid)}┼${'─'.repeat(wHash)}┼${'─'.repeat(wDescription)}┤`;
    let botBorder = `└${'─'.repeat(wStatus)}┴${'─'.repeat(wTime)}┴${'─'.repeat(wGuid)}┴${'─'.repeat(wHash)}┴${'─'.repeat(wDescription)}┘`; console.log('=========================================== EXECUTION SUMMARY ===========================================');
    
    console.log(topBorder);
    console.log(`│ ${pad('Status', wStatus - 2)} │ ${pad('Timestamp', wTime - 2)} │ ${pad('Message GUID', wGuid - 2)} │ ${pad('Payload MD5', wHash - 2)} │ ${pad('Description', wDescription - 2)} │`);
    console.log(midBorder);
    rows.forEach(r => {
        console.log(`│ ${pad(r.type, wStatus - 2)} │ ${pad(r.timestamp, wTime - 2)} │ ${pad(r.guid, wGuid - 2)} │ ${pad(r.md5, wHash - 2)} │ ${pad(r.status, wDescription - 2)} │`);
    });
    console.log(botBorder); console.log('=========================================== EXECUTION INFORM. ===========================================');
}
/* ============================================================
   MD5 NORMALIZATION ============================================================ */
function normalizeMd5(body) {
    if (!body) return 'N/A';
    try {
        let json = JSON.parse(body);
        let rawPaths = pm.collectionVariables.get('dynamic_json_paths');
        let dynamicPaths = [
            'Control_Record.request_guid',
            'Record_Data.item.alloc_nmbr'
        ];
        if (rawPaths) {
            try {
                dynamicPaths = typeof rawPaths === 'string'
                    ? JSON.parse(rawPaths)
                    : rawPaths;
            } catch (e) {
                dynamicPaths = String(rawPaths).split(',').map(function (path) {
                    return path.trim();
                });
            }
        }
        if (!Array.isArray(dynamicPaths)) dynamicPaths = [dynamicPaths];
        function maskPath(node, pathParts) {
            if (!node || pathParts.length === 0) return;
            if (Array.isArray(node)) {
                node.forEach(function (item) {
                    maskPath(item, pathParts);
                });
                return;
            }
            let key = pathParts[0];
            if (!Object.prototype.hasOwnProperty.call(node, key)) return;
            if (pathParts.length === 1) {
                node[key] = '';
                return;
            }
            maskPath(node[key], pathParts.slice(1));
        }
        function sort(obj) {
            if (!obj || typeof obj !== 'object') return obj;
            if (Array.isArray(obj)) {
                return obj.map(sort);
            }
            let result = {};
            Object.keys(obj).sort().forEach(k => {
                result[k] = sort(obj[k]);
            });
            return result;
        }
        dynamicPaths.forEach(function (path) {
            maskPath(json, String(path).split('.'));
        });
        let clean = sort(json);
        return CryptoJS.MD5(JSON.stringify(clean)).toString();
    } catch (e) {
        return CryptoJS.MD5(body.trim()).toString();
    }
}
function hasSuccessfulHistory(hash, history) {
    return (history || getHistory()).some(function (entry) {
        return entry.md5 === hash && entry.type === HISTORY_TYPE.SUCCESS;
    });
}

function isRetryHistory(entry) {
    return entry.type === HISTORY_TYPE.RETRY ||
        entry.type === HISTORY_TYPE.ERROR;
}

function isManuallyCancelledRetry(entry) {
    return manualCancelMsgId && entry.guid === manualCancelMsgId && isRetryHistory(entry);
}

function hasBlockingHistory(hash, excludedGuid, history) {
    return (history || getHistory()).some(function (entry) {
        if (entry.md5 !== hash) return false;
        if (isManuallyCancelledRetry(entry)) return false;
        if (excludedGuid && entry.guid === excludedGuid && (
            entry.type === HISTORY_TYPE.RETRY ||
            entry.type === HISTORY_TYPE.ERROR
        )) {
            return false;
        }
        if (entry.type === HISTORY_TYPE.SUCCESS ||
            entry.type === HISTORY_TYPE.RETRY ||
            entry.type === HISTORY_TYPE.ERROR) {
            return true;
        }
        return hasSuccessfulHistory(hash, [entry]);
    });
}
/* ============================================================
   REQUEST SNAPSHOT ============================================================ */
function getRequestUrl() {
    let rawUrl = pm.request.url.toString();
    return pm.variables.replaceIn(rawUrl);
}
function cloneRequest() {
    let requestBody = pm.request.body ? JSON.parse(JSON.stringify(pm.request.body)) : null;
    if (requestBody && typeof requestBody.raw === 'string') requestBody.raw = pm.variables.replaceIn(requestBody.raw);
    return { method: pm.request.method, url: getRequestUrl(), headers: JSON.parse(JSON.stringify(pm.request.headers)), body: requestBody };
}
function queueGet() {
    let raw = pm.environment.get(queueKey);
    if (!raw) return [];
    try {
        return JSON.parse(raw);
    } catch (e) {
        return [];
    }
}
function queueSave(q) {
    pm.environment.set(queueKey, JSON.stringify(q));
}
function isHashQueued(hash, queue) {
    return (queue || queueGet()).some(function (item) {
        return item.md5 === hash;
    });
}
function duplicateMessageGuid(hash) {
    let successful = getHistory().find(function (entry) {
        return entry.md5 === hash && entry.type === HISTORY_TYPE.SUCCESS;
    });
    if (successful) {
        return successful.guid;
    }
    let pending = queueGet().find(function (item) {
        return item.md5 === hash;
    });
    return pending ? pending.guid : null;
}
function duplicateStatus(hash) {
    let messageGuid = duplicateMessageGuid(hash);
    if (!messageGuid) return 'Duplicate payload';
    let successful = getHistory().some(function (entry) {
        return entry.md5 === hash && entry.type === HISTORY_TYPE.SUCCESS && entry.guid === messageGuid;
    });
    return successful
        ? 'Duplicate payload; successful message: ' + messageGuid
        : 'Duplicate payload; pending message: ' + messageGuid;
}
function applyManualCancellation() {
    if (!manualCancelMsgId) return;
    let queue = queueGet();
    let history = getHistory();
    let queuedMessage = queue.find(function (item) {
        return item.guid === manualCancelMsgId;
    });
    let retryExists = queuedMessage && history.some(function (entry) {
        return entry.guid === queuedMessage.guid && entry.md5 === queuedMessage.md5 && isRetryHistory(entry);
    });
    if (queuedMessage && !retryExists) {
        throw new Error('Cannot cancel message ' + manualCancelMsgId + ': queued message has no RETRY or ERROR history.');
    }
    if (!queuedMessage) {
        let historyMessage = history.find(function (entry) {
            return entry.guid === manualCancelMsgId;
        });
        if (!historyMessage) {
            throw new Error('Cannot cancel message ' + manualCancelMsgId + ': message was not found.');
        }
        if (!isRetryHistory(historyMessage)) {
            throw new Error('Cannot cancel message ' + manualCancelMsgId + ': history type is ' + historyMessage.type + ', expected RETRY or ERROR.');
        }
        throw new Error('Cannot cancel message ' + manualCancelMsgId + ': it is not currently queued.');
    }
    let cancelled = queue.filter(function (item) {
        return item.guid === manualCancelMsgId && history.some(function (entry) {
            return entry.guid === item.guid && entry.md5 === item.md5 && isRetryHistory(entry);
        });
    });
    if (cancelled.length === 0) return;
    queue = queue.filter(function (item) {
        return !cancelled.some(function (cancelledItem) {
            return cancelledItem.guid === item.guid && cancelledItem.md5 === item.md5;
        });
    });
    queueSave(queue);
    cancelled.forEach(function (item) {
        addHistory({ type: HISTORY_TYPE.CANCELLED, timestamp: new Date().toISOString(), guid: item.guid, md5: item.md5, status: 'Manually cancelled' });
    });
    pm.environment.unset('manual_cancel_msgid');
}
function queueAdd(snapshot, guid, md5) {
    let q = queueGet();
    if (hasSuccessfulHistory(md5)) {
        return false;
    }
    if (isHashQueued(md5, q)) {
        return false;
    }
    let retryQueueSize = q.length + 1;
    q.forEach(function (item, index) {
        item.retryIndex = item.retryIndex || index + 1;
        item.retryQueueSize = retryQueueSize;
    });
    q.push({ guid: guid, md5: md5, created: new Date().toISOString(), retryIndex: retryQueueSize, retryQueueSize: retryQueueSize, request: snapshot });
    queueSave(q);
    if (verboseLogging) console.log('[QUEUE] Request stored.');
    return true;
}
/* ============================================================
   REQUEST VARIABLES ============================================================ */
let cpiHost = pm.environment.get('cpi_host') || pm.variables.get('cpi_host') || '<cpihost>';
let erpHost = pm.environment.get('erp_host') || pm.variables.get('erp_host') || '<erphost>';
let erpClient = pm.environment.get('erp_client') || pm.variables.get('erp_client') || '<erpclient>';

function printMonitoringLinks(messageGuid) {
    if (!messageGuid) return;
    let sapGuid = String(messageGuid).replace(/-/g, '').toUpperCase();
    let cpiMonitoringUrl = 'https://' + cpiHost + '/shell/monitoring/Messages/%7B%22identifier%22%3A%22' + messageGuid + '%22%7D';
    let erpMonitoringUrl = 'https://' + erpHost + ':44300/sap/bc/gui/sap/its/webgui?sap-client=' + erpClient + '&~transaction=*SXI_SHOW_MESSAGE%20MSGGUID=' + sapGuid;
    console.log('CPI Monitoring URL: ' + cpiMonitoringUrl);
    console.log('ERP Monitoring URL: ' + erpMonitoringUrl);
    console.log('');
}
function markSkippedTest(reason) {
    if (pm.test && pm.test.skip) {
        pm.test.skip('CPI request skipped: ' + reason, function () {});
    }
}
function recordControllerTest(name, success, details) {
    if (pm.test) {
        pm.test(name, function () {
            pm.expect(success, details || 'Controller delivery failed').to.eql(true);
        });
    } else if (!success) {
        throw new Error(details || 'Controller delivery failed');
    }
}
/* ============================================================ OAUTH ============================================================ */
let tokenUrl = pm.environment.get('token_url');
let clientId = pm.environment.get('client_id');
let clientSecret = pm.environment.get('client_secret');
function clearToken() {
    pm.environment.unset('access_token');
    pm.environment.unset('access_token_timestamp');
    pm.environment.unset('access_token_expires_in');
}
function handleOAuthFailure(status) {
    let blockedBySuccess = hasSuccessfulHistory(md5);
    let blockedByQueue = isHashQueued(md5);
    let blocked = blockedBySuccess || blockedByQueue;
    if (blocked) {
        let duplicate = duplicateStatus(md5);
        addHistory({ type: HISTORY_TYPE.SKIPPED, timestamp: new Date().toISOString(), guid: guid, md5: md5, status: duplicate });
        markSkippedTest(duplicate);
    } else {
        queueAdd(cloneRequest(), guid, md5);
        addHistory({ type: HISTORY_TYPE.RETRY, timestamp: new Date().toISOString(), guid: guid, md5: md5, status: status });
    }
    printHistory();
    if (blocked) printMonitoringLinks(duplicateMessageGuid(md5));
    releaseLock();
    if (!blocked) recordControllerTest('CPI OAuth token acquisition', false, status);
    if (pm.execution && pm.execution.skipRequest) pm.execution.skipRequest();
}
function getToken(callback) {
    let token = pm.environment.get('access_token');
    let timestamp = parseInt(pm.environment.get('access_token_timestamp') || '0', 10);
    let expiry = parseInt(pm.environment.get('access_token_expires_in') || '3600', 10);
    let valid = token && ((Date.now() / 1000) < timestamp + expiry - 60);
    if (valid) {
        callback(token);
        return;
    }
    if (!tokenUrl) {
        handleOAuthFailure('OAuth configuration missing');
        return;
    }
    if (verboseLogging) console.log('[OAUTH] Requesting new token.');
    try {
        pm.sendRequest({
            url: tokenUrl,
            method: 'POST',
            header: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Authorization': 'Basic ' + btoa(clientId + ':' + clientSecret)
            },
            body: {
                mode: 'urlencoded',
                urlencoded: [
                    {
                        key: 'grant_type',
                        value: 'client_credentials'
                    }
                ]
            }
        }, function (err, res) {
            if (err) {
                handleOAuthFailure('OAuth transport error: ' + (err.message || err));
                return;
            }
            if (!res || res.code !== 200) {
                handleOAuthFailure('OAuth ' + (res ? res.code : 'No response'));
                return;
            }

            let data;
            try {
                data = res.json();
            } catch (e) {
                handleOAuthFailure('OAuth invalid token response: ' + (e.message || e));
                return;
            }
            if (!data || !data.access_token) {
                handleOAuthFailure('OAuth token missing in response');
                return;
            }
            pm.environment.set('access_token', data.access_token);
            pm.environment.set('access_token_timestamp', Math.floor(Date.now() / 1000));
            pm.environment.set('access_token_expires_in', data.expires_in || 3600);
            callback(data.access_token);
        });
    } catch (e) {
        handleOAuthFailure('OAuth request error: ' + (e.message || e));
    }
}
/* ============================================================
   SEND REQUEST FROM SNAPSHOT ============================================================ */
function executeSnapshot(item, token, callback) {
    let req = item.request;
    let requestUrl = getRequestUrl();
    let headers = Array.isArray(req.headers)
        ? req.headers.map(function (header) {
            return Object.assign({}, header);
        })
        : [];
    headers.push({
        key: 'Authorization',
        value: 'Bearer ' + token
    });
    headers.push({
        key: 'SapQualityOfService',
        value: 'ExactlyOnceInOrder'
    });
    let loggedHeaders = headers.map(function (header) {
        let safeHeader = Object.assign({}, header);
        if (String(safeHeader.key || '').toLowerCase() === 'authorization') {
            safeHeader.value = '<redacted>';
        }
        return safeHeader;
    });

    if (verboseLogging) {
        console.log('================ OUTGOING REQUEST =====================');
        console.log('URL:');
        console.log(requestUrl);
        console.log('METHOD:');
        console.log(req.method);
        console.log('HEADERS:');
        console.log(JSON.stringify(loggedHeaders, null, 2));
        if (req.body && req.body.raw) {
            console.log('BODY:');
            console.log(req.body.raw);
        }
        console.log('=======================================================');
    }

    pm.sendRequest({
        url: requestUrl,
        method: req.method,
        header: headers,
        body: req.body
    }, function (err, res) {
        let code = res ? res.code : 'ERR';
        let status = res ? res.status : 'Transport Error';
        let retryIndex = item.retryIndex || 1;
        let retryQueueSize = item.retryQueueSize || 1;
        let responseBody = '';
        try {
            responseBody = res ? res.text() : '';
        } catch (e) {
            responseBody = '<unable to read body>';
        }
        let responseHeaders = '';
        try {
            responseHeaders = res && res.headers
                ? JSON.stringify(res.headers.toJSON(), null, 2)
                : '<unable to read headers>';
        } catch (e) {
            responseHeaders = '<unable to read headers>';
        }

        if (err) {
            console.error('[HTTP ERROR]');
            console.error(err);
        }
        if (verboseLogging) {
            console.log('================ RESPONSE =============================');
            console.log('HTTP ' + code + ' ' + status);
            console.log('Headers:');
            console.log(responseHeaders);
            console.log('Body:');
            console.log(responseBody);
            console.log('=======================================================');
        }

        let success = !err && res && code >= 200 && code < 300;
        let statusMessage = code + ' ' + status + (item.forced ? ' - forced message sent ignoring quality of service' : '');
        addHistory({ type: success ? HISTORY_TYPE.SUCCESS : HISTORY_TYPE.RETRY, timestamp: new Date().toISOString(), guid: item.guid, md5: item.md5, status: statusMessage });
        callback(success, statusMessage);
    });
}
/* ============================================================
   QUEUE PROCESSOR ============================================================ */
function processQueue(token, done) {
    let queue = queueGet(); if (queue.length === 0) {
        done();
        return;
    }
    if (verboseLogging) console.log('[QUEUE] Processing ' + queue.length + ' item(s).');
    if (!queue.some(function (item) {
        return item.retryIndex && item.retryQueueSize;
    })) {
        queue.forEach(function (item, index) {
            item.retryIndex = index + 1;
            item.retryQueueSize = queue.length;
        });
        queueSave(queue);
    }
    let item = queue[0];
    let itemBlocked = hasBlockingHistory(item.md5, item.guid);
    if (itemBlocked) {
        queue.shift();
        queueSave(queue);
        if (verboseLogging) console.log('[QUEUE] Skipped finalized payload ' + item.guid);
        processQueue(token, done);
        return;
    }
    item.retryIndex = item.retryIndex || 1;
    item.retryQueueSize = item.retryQueueSize || queue.length;
    if (verboseLogging) console.log('[QUEUE] Retrying ' + item.retryIndex + '/' + item.retryQueueSize + ' (' + item.guid + ').');
    executeSnapshot(item, token,
        function (success, responseStatus) {
            if (success) {
                recordControllerTest('CPI delivery [' + item.guid + ']', true, responseStatus);
                let retrySuccessRecorded = getHistory().some(function (entry) {
                    return entry.type === HISTORY_TYPE.SUCCESS && entry.guid === item.guid && entry.md5 === item.md5;
                });
                if (!retrySuccessRecorded) {
                    addHistory({ type: HISTORY_TYPE.SUCCESS, timestamp: new Date().toISOString(), guid: item.guid, md5: item.md5, status: responseStatus });
                }
                queue.shift();
                queueSave(queue);
                if (verboseLogging) console.log('[QUEUE] Delivered ' + item.guid);
                processQueue(token, done);
            } else {
                console.error('================ QUEUE DELIVERY FAILED ================');
                console.error('GUID : ' + item.guid);
                console.error('MD5  : ' + item.md5);
                console.error('URL  : ' + getRequestUrl());
                console.error('RETRY: ' + item.retryIndex + '/' + item.retryQueueSize);
                console.error('TIME : ' + new Date().toISOString());
                console.error('=======================================================');
                printHistory();
                printMonitoringLinks(item.guid);
                releaseLock();
                recordControllerTest('CPI delivery [' + item.guid + ']', false, responseStatus);
                if (pm.execution && pm.execution.skipRequest) {
                    pm.execution.skipRequest();
                }
            }
        }
    );
}
/* ============================================================
   MAIN PIPELINE ============================================================ */
if (!manualForcedSent) applyManualCancellation();
if (manualForcedSent) pm.environment.unset('manual_forced_sent');
getToken(function (token) {
    let snapshot = cloneRequest();
    let continueWithMain = function () {
        if (!manualForcedSent) {
            let latestHistory = getHistory();
            let successfulPayload = hasSuccessfulHistory(md5, latestHistory);
            let pendingPayload = isHashQueued(md5);
            if (successfulPayload || pendingPayload) {
                let duplicate = duplicateStatus(md5);
                addHistory({ type: HISTORY_TYPE.SKIPPED, timestamp: new Date().toISOString(), guid: guid, md5: md5, status: duplicate });
                markSkippedTest(duplicate);
                printHistory();
                printMonitoringLinks(duplicateMessageGuid(md5));
                releaseLock();
                if (pm.execution && pm.execution.skipRequest) {
                    pm.execution.skipRequest();
                }
                return;
            }
        }
            executeSnapshot(
                {
                    guid: guid,
                    md5: md5,
                    request: snapshot,
                    forced: manualForcedSent
                },
                token,
                function (success, responseStatus) {
                    if (success) {
                        if (verboseLogging) console.log('[MAIN] Delivered.');
                    } else {
                        console.error('[MAIN] Failed. Queued.');
                        queueAdd(snapshot, guid, md5);
                        if (getHistory().slice(-1)[0].status.startsWith('401')) {
                            clearToken();
                        }
                    }
                    printHistory();
                    printMonitoringLinks(guid);
                    releaseLock();
                    recordControllerTest('CPI delivery [' + guid + ']', success, responseStatus);
                    if (pm.execution && pm.execution.skipRequest) {
                        pm.execution.skipRequest();
                    }
                }
            );
        };
    if (manualForcedSent) {
        continueWithMain();
    } else {
        processQueue(token, continueWithMain);
    }
});
