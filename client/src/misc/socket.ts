
import { ActionResult, ClientSocket, PlayerSocket, ReservedEvent, ServerSocket } from "jparty-shared";
import { useSyncExternalStore } from "react";
import { io } from "socket.io-client";

const url = import.meta.env.PROD ? "" : `http://localhost:${import.meta.env.VITE_SERVER_PORT || 3000}`;

// phones drop off the network all the time, so be quick about getting them back on
const options = { transports: ["websocket", "polling"], reconnectionDelay: 250, reconnectionDelayMax: 1500, timeout: 5000 };

export const socket = import.meta.env.VITE_OFFLINE ? io(options) : io(url, options);

// =================
// connection status
// =================
export enum ConnectionStatus {
    Connecting, // we haven't connected for the first time yet
    Connected,
    Reconnecting,
    Replaced // the server disconnected us on purpose, because this client connected from somewhere else (i.e. another tab)
}

let connectionStatus = ConnectionStatus.Connecting;
const connectionStatusListeners = new Set<() => void>();

function setConnectionStatus(status: ConnectionStatus) {
    connectionStatus = status;
    connectionStatusListeners.forEach(listener => listener());
}

function subscribeToConnectionStatus(listener: () => void) {
    connectionStatusListeners.add(listener);
    return () => { connectionStatusListeners.delete(listener); };
}

export function useConnectionStatus() {
    return useSyncExternalStore(subscribeToConnectionStatus, () => connectionStatus);
}

// =================
// clock sync
// =================
interface ClockSample {
    rttMs: number,
    offsetMs: number
}

// estimate the offset between the server's clock and this client's clock. the fairness of the buzzer depends on this, and the first few samples
// aren't very accurate because the page is still busy loading. so we keep sampling for as long as we're connected
const CLOCK_SYNC_INTERVAL_MS = 3000;
const CLOCK_SYNC_BURST_DELAYS_MS = [0, 200, 400, 800];
const MAX_CLOCK_SAMPLES = 20;

let clockSamples: ClockSample[] = [];
let serverClockOffsetMs = 0;
let latestRttMs: number | null = null;

function syncClock() {
    if (!socket.connected) {
        return;
    }

    const sentTimeMs = Date.now();
    socket.emit(ClientSocket.SyncClock, latestRttMs, (serverTimeMs: number) => {
        const rttMs = Date.now() - sentTimeMs;

        latestRttMs = rttMs;
        clockSamples = [...clockSamples, { rttMs: rttMs, offsetMs: serverTimeMs - (sentTimeMs + (rttMs / 2)) }].slice(-MAX_CLOCK_SAMPLES);

        // the sample with the lowest round trip time gives the most accurate offset estimate
        serverClockOffsetMs = clockSamples.reduce((best, sample) => (sample.rttMs < best.rttMs) ? sample : best).offsetMs;
    });
}

// convert a timestamp on the server's clock to this client's clock
export function estimateClientTimeMs(serverTimeMs: number) {
    return serverTimeMs - serverClockOffsetMs;
}

// convert a timestamp on this client's clock to the server's clock
export function estimateServerTimeMs(clientTimeMs: number) {
    return clientTimeMs + serverClockOffsetMs;
}

// =================
// dead connection detection
// =================

// when a phone loses its network, the socket still looks connected but nothing gets through. syncing our clock means we should be hearing
// from the server regularly, so if we don't: start over with a new connection
const CONNECTION_CHECK_INTERVAL_MS = 1000;
const MAX_SILENCE_DURATION_MS = 7000;
const MAX_SILENCE_AFTER_SLEEP_DURATION_MS = 2500;

let lastHeardTimeMs = Date.now();
let lastCheckTimeMs = Date.now();
let lastSyncTimeMs = 0;

const handleHeardFromServer = () => { lastHeardTimeMs = Date.now(); };

setInterval(() => {
    const nowMs = Date.now();
    const wasAsleep = (nowMs - lastCheckTimeMs) > (CONNECTION_CHECK_INTERVAL_MS * 3);
    lastCheckTimeMs = nowMs;

    if (!socket.connected) {
        return;
    }

    if (wasAsleep) {
        // this page was suspended, so of course we haven't heard anything. give the server a chance to answer before giving up on it
        lastHeardTimeMs = nowMs - (MAX_SILENCE_DURATION_MS - MAX_SILENCE_AFTER_SLEEP_DURATION_MS);
    }

    if (wasAsleep || ((nowMs - lastSyncTimeMs) >= CLOCK_SYNC_INTERVAL_MS)) {
        lastSyncTimeMs = nowMs;
        syncClock();
    }

    if ((nowMs - lastHeardTimeMs) > MAX_SILENCE_DURATION_MS) {
        // closing the underlying engine (as opposed to the socket) lets socket.io reconnect on its own
        socket.io.engine.close();
    }
}, CONNECTION_CHECK_INTERVAL_MS);

// =================
// player actions
// =================

// an action is any tap that the player expects something to happen in response to. we keep resending it until the server confirms that it was handled,
// even if we have to reconnect in the meantime. the server ignores any duplicates
interface PendingAction {
    id: string,
    event: PlayerSocket,
    args: any[],
    expirationTimeMs: number,
    retryDelayMs: number,
    onRejected?: () => void,
    retryTimeout?: NodeJS.Timeout
}

const ACTION_RETRY_DELAY_MS = 1500;
const ACTION_EXPIRATION_DURATION_MS = 20 * 1000;

const pendingActions = new Map<string, PendingAction>();
let isInSession = false;

function sendAction(action: PendingAction) {
    clearTimeout(action.retryTimeout);

    if (Date.now() > action.expirationTimeMs) {
        pendingActions.delete(action.id);
        action.onRejected?.();
        return;
    }

    action.retryTimeout = setTimeout(() => sendAction(action), action.retryDelayMs);

    if (!socket.connected || !isInSession) {
        // it'll be sent as soon as we're back
        return;
    }

    socket.emit(ClientSocket.Action, action.id, action.event, action.args, (result: ActionResult) => {
        if ((result === ActionResult.NotInSession) || !pendingActions.has(action.id)) {
            return;
        }

        clearTimeout(action.retryTimeout);
        pendingActions.delete(action.id);

        if (result === ActionResult.Rejected) {
            action.onRejected?.();
        }
    });
}

interface ActionOptions {
    retryDelayMs?: number,
    replacePrevious?: boolean // if we're still trying to send an older version of this action, give up on it. otherwise it could arrive after this one
}

export function emitAction(event: PlayerSocket, args: any[], onRejected?: () => void, options: ActionOptions = {}) {
    if (options.replacePrevious) {
        for (const pendingAction of pendingActions.values()) {
            if (pendingAction.event === event) {
                clearTimeout(pendingAction.retryTimeout);
                pendingActions.delete(pendingAction.id);
            }
        }
    }

    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const action: PendingAction = {
        id: id,
        event: event,
        args: args,
        expirationTimeMs: Date.now() + ACTION_EXPIRATION_DURATION_MS,
        retryDelayMs: options.retryDelayMs ?? ACTION_RETRY_DELAY_MS,
        onRejected: onRejected
    };

    pendingActions.set(id, action);
    sendAction(action);
}

// =================
// lifecycle
// =================
socket.on(ReservedEvent.Connect, () => {
    setConnectionStatus(ConnectionStatus.Connected);

    // whatever network we're on now may have nothing to do with the last one
    clockSamples = [];
    latestRttMs = null;

    handleHeardFromServer();
    socket.io.engine.on("packet", handleHeardFromServer);

    CLOCK_SYNC_BURST_DELAYS_MS.forEach(delayMs => setTimeout(syncClock, delayMs));
});

socket.on(ReservedEvent.Disconnect, (reason: string) => {
    isInSession = false;
    setConnectionStatus((reason === "io server disconnect") ? ConnectionStatus.Replaced : ConnectionStatus.Reconnecting);
});

// the server sends this any time we join or rejoin a session
socket.on(ServerSocket.UpdateSessionName, () => {
    isInSession = true;
    pendingActions.forEach(sendAction);
});
