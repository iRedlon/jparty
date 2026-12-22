import { PlayerSocket, ServerSocket, SessionTimeoutType } from "jparty-shared";
import { useEffect, useState, useSyncExternalStore } from "react";

import { estimateClientTimeMs, socket } from "./socket";

// see "Scheduled Action Windows" in the documentation overview
export interface ActionWindow {
    id: number,
    serverOpenTimeMs: number
}

const actionWindows: { [key in SessionTimeoutType]?: ActionWindow } = {};
const listeners = new Set<() => void>();

// this is registered at the top level (as opposed to within a component) because a window's schedule may arrive before the component that needs it is on screen
socket.on(ServerSocket.StartTimeout, (timeoutType: SessionTimeoutType, openTimeMs: number, _closeTimeMs: number, windowID: number) => {
    actionWindows[timeoutType] = { id: windowID, serverOpenTimeMs: openTimeMs };
    listeners.forEach(listener => listener());
});

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function getActionWindow(timeoutType: SessionTimeoutType) {
    return actionWindows[timeoutType];
}

// returns the latest window of this type, and whether or not it's open yet
// "isPrompted" must only be true once the component is on screen and showing the player what they're waiting for. that's when we tell the server that we're ready
export function useActionWindow(timeoutType: SessionTimeoutType, isPrompted: boolean): [ActionWindow | undefined, boolean] {
    const actionWindow = useSyncExternalStore(subscribe, () => actionWindows[timeoutType]);
    const [, forceRender] = useState(0);

    const windowID = actionWindow?.id;
    const remainingMs = actionWindow ? (estimateClientTimeMs(actionWindow.serverOpenTimeMs) - Date.now()) : 0;
    const isOpen = isPrompted && !!actionWindow && (remainingMs <= 0);

    useEffect(() => {
        if (!isPrompted || (windowID === undefined)) {
            return;
        }

        socket.emit(PlayerSocket.ResponseWindowArrived, timeoutType, windowID, Math.round(remainingMs));
    }, [isPrompted, windowID]);

    useEffect(() => {
        if (!isPrompted || !actionWindow || isOpen) {
            return;
        }

        // timeouts can fire slightly early, so keep checking until it's really open
        const interval = setInterval(() => forceRender(count => count + 1), Math.min(Math.max(remainingMs, 10), 50));
        return () => clearInterval(interval);
    }, [isPrompted, actionWindow, isOpen]);

    return [actionWindow, isOpen];
}
