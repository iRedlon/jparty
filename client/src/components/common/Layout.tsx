
import {
    AttemptReconnectResult, ClientSocket, cloneSessionPlayers, HostServerSocket, HostSocket, Player, PlayerResponses,
    ReservedEvent, ServerSocket, SessionPlayers, SessionState, SessionUpdate, Signatures, SignatureVersions, SocketID, TriviaClue, TriviaRound
} from "jparty-shared";
import { ComponentType, createContext, useEffect, useMemo, useRef, useState } from "react";
import { isMobile } from "react-device-detect";

import ConnectionStatusAlert from "./ConnectionStatusAlert";
import { getClientID, joinSessionName } from "../../misc/client-utils";
import { addMockSocketEventHandler, removeMockSocketEventHandler } from "../../misc/mock-socket";
import { getOwnPlayerID } from "../../misc/own-player";
import { isQAPlayer, updateQASessionName } from "../../misc/qa-dashboard";
import { socket } from "../../misc/socket";
import { LocalStorageKey } from "../../misc/ui-constants";

// shared state accessible by any client
interface LayoutContextData {
    debugMode: boolean,
    isSpectator: boolean,
    isPlayer: boolean,
    setIsPlayer: Function,
    sessionName: string,
    sessionState: SessionState,
    sessionPlayers: SessionPlayers,
    triviaRound: TriviaRound | undefined,
    categoryIndex: number,
    clueIndex: number,
    spotlightResponderID: SocketID
};

export const LayoutContext = createContext<LayoutContextData>({} as any);

const MAX_SCREEN_LOAD_ATTEMPTS = 3;
const SCREEN_LOAD_RETRY_DELAY_MS = 1000;

// clients only download the screen that they're actually going to use. most importantly: phones don't need anything that belongs to the host
async function loadScreen(isPlayer: boolean): Promise<ComponentType> {
    for (let attempt = 1; ; attempt++) {
        try {
            const screen = isPlayer ? await import("../player/PlayerLayout") : await import("../host/HostLayout");
            return screen.default;
        }
        catch (e) {
            console.error(e);

            // some browsers never retry a failed import, so the only thing left to try is a fresh start
            if (attempt >= MAX_SCREEN_LOAD_ATTEMPTS) {
                location.reload();
            }

            await new Promise(resolve => setTimeout(resolve, SCREEN_LOAD_RETRY_DELAY_MS));
        }
    }
}

export default function Layout() {
    const [debugMode, setDebugMode] = useState(import.meta.env.DEV);
    const [isSpectator, setIsSpectator] = useState(false);
    const [isPlayer, setIsPlayer] = useState(isQAPlayer || isMobile || !!joinSessionName || localStorage[LocalStorageKey.IsPlayer]);
    const [sessionName, setSessionName] = useState("");
    const [sessionState, setSessionState] = useState(SessionState.Lobby);
    const [sessionPlayers, setSessionPlayers] = useState<SessionPlayers>({});
    const [signatures, setSignatures] = useState<Signatures>({});
    const [signatureCanvasPath, setSignatureCanvasPath] = useState<any[]>([]);
    const [triviaRound, setTriviaRound] = useState<TriviaRound>();
    const [categoryIndex, setCategoryIndex] = useState(-1);
    const [clueIndex, setClueIndex] = useState(-1);
    const [spotlightResponderID, setSpotlightResponderID] = useState<SocketID>("");
    const [hostScreen, setHostScreen] = useState<{ Screen: ComponentType }>();
    const [playerScreen, setPlayerScreen] = useState<{ Screen: ComponentType }>();

    const Screen = (isPlayer ? playerScreen : hostScreen)?.Screen;
    const isScreenReady = !!Screen;
    const isScreenReadyRef = useRef(false);

    const requestedHostSessionRef = useRef(false);

    // our socket handlers are only registered once, so they need refs in order to see the latest version of any state
    const isPlayerRef = useRef(isPlayer);
    const signaturesRef = useRef(signatures);
    const sessionStateRef = useRef(sessionState);
    isPlayerRef.current = isPlayer;
    signaturesRef.current = signatures;
    sessionStateRef.current = sessionState;

    useEffect(() => {
        window.addEventListener(ReservedEvent.VisibilityChange, handleVisibilityChange);

        socket.on(ReservedEvent.Connect, handleConnect);
        socket.on(ReservedEvent.Disconnect, handleDisconnect);
        socket.on(ServerSocket.EnableDebugMode, handleEnableDebugMode);
        socket.on(ServerSocket.UpdateSpectatorStatus, handleUpdateSpectatorStatus);
        socket.on(ServerSocket.CancelGame, handleCancelGame);
        socket.on(ServerSocket.UpdateSessionName, handleUpdateSessionName);
        socket.on(ServerSocket.UpdateSession, handleUpdateSession);
        socket.on(ServerSocket.UpdateSignatures, handleUpdateSignatures);
        socket.on(HostServerSocket.UpdatePlayerResponses, handleUpdatePlayerResponses);
        socket.on(ServerSocket.UpdateTriviaRound, handleUpdateTriviaRound);
        socket.on(ServerSocket.UpdateTriviaClue, handleUpdateTriviaClue);
        socket.on(ServerSocket.SelectClue, handleSelectClue);

        addMockSocketEventHandler(ServerSocket.UpdateSessionName, handleUpdateSessionName);
        addMockSocketEventHandler(ServerSocket.UpdateSessionState, handleUpdateSessionState);
        addMockSocketEventHandler(ServerSocket.UpdateSessionPlayers, handleUpdateSessionPlayers);
        addMockSocketEventHandler(ServerSocket.UpdateTriviaRound, handleUpdateTriviaRound);
        addMockSocketEventHandler(ServerSocket.SelectClue, handleSelectClue);
        addMockSocketEventHandler(ServerSocket.UpdateSpotlightResponderID, handleUpdateSpotlightResponderID);

        return () => {
            window.removeEventListener(ReservedEvent.VisibilityChange, handleVisibilityChange);

            socket.off(ReservedEvent.Connect, handleConnect);
            socket.off(ReservedEvent.Disconnect, handleDisconnect);
            socket.off(ServerSocket.EnableDebugMode, handleEnableDebugMode);
            socket.off(ServerSocket.UpdateSpectatorStatus, handleUpdateSpectatorStatus);
            socket.off(ServerSocket.CancelGame, handleCancelGame);
            socket.off(ServerSocket.UpdateSessionName, handleUpdateSessionName);
            socket.off(ServerSocket.UpdateSession, handleUpdateSession);
            socket.off(ServerSocket.UpdateSignatures, handleUpdateSignatures);
            socket.off(HostServerSocket.UpdatePlayerResponses, handleUpdatePlayerResponses);
            socket.off(ServerSocket.UpdateTriviaRound, handleUpdateTriviaRound);
            socket.off(ServerSocket.UpdateTriviaClue, handleUpdateTriviaClue);
            socket.off(ServerSocket.SelectClue, handleSelectClue);

            removeMockSocketEventHandler(ServerSocket.UpdateSessionName, handleUpdateSessionName);
            removeMockSocketEventHandler(ServerSocket.UpdateSessionState, handleUpdateSessionState);
            removeMockSocketEventHandler(ServerSocket.UpdateSessionPlayers, handleUpdateSessionPlayers);
            removeMockSocketEventHandler(ServerSocket.UpdateTriviaRound, handleUpdateTriviaRound);
            removeMockSocketEventHandler(ServerSocket.SelectClue, handleSelectClue);
            removeMockSocketEventHandler(ServerSocket.UpdateSpotlightResponderID, handleUpdateSpotlightResponderID);
        }
    }, []);

    // clients disconnect all the time. it happens *UNRELIABLY* when changing tabs, apps, turning your phone on and off, etc.
    // as long as we're connected, the server will tell us about everything that changes. so the only time we could be missing something is right after
    // we've connected, or when the user comes back to this tab. those are the only times that we ask to be caught up

    useEffect(() => {
        if (isScreenReady) {
            return;
        }

        const isPlayerScreen = !!isPlayer;
        loadScreen(isPlayerScreen).then(Screen => (isPlayerScreen ? setPlayerScreen : setHostScreen)({ Screen: Screen }));
    }, [isPlayer]);

    // the server sends us everything as soon as we introduce ourselves. so don't do that until our screen is here, and listening for it
    useEffect(() => {
        isScreenReadyRef.current = isScreenReady;

        // it's possible that we connected before we were ready for it
        if (isScreenReady && socket.connected) {
            handleConnect();
        }
    }, [isScreenReady]);

    useEffect(() => {
        if (isPlayer) {
            localStorage.setItem(LocalStorageKey.IsPlayer, "true");
        }
    }, [isPlayer]);

    const handleVisibilityChange = () => {
        if (document.visibilityState !== "visible") {
            return;
        }

        if (socket.connected) {
            handleConnect();
        }
        else {
            // don't wait around for the next automatic reconnection attempt
            socket.connect();
        }
    }

    const handleConnect = () => {
        if (!isScreenReadyRef.current) {
            return;
        }

        if (localStorage[LocalStorageKey.SessionName]) {
            // let the server know which signatures we have, so it doesn't need to send them again
            const signatureVersions: SignatureVersions = {};
            for (const publicID in signaturesRef.current) {
                signatureVersions[publicID] = signaturesRef.current[publicID].version;
            }

            socket.emit(ClientSocket.AttemptReconnect, localStorage[LocalStorageKey.SessionName], getClientID(), signatureVersions, (result: AttemptReconnectResult) => {
                switch (result) {
                    case AttemptReconnectResult.StaleSession:
                    case AttemptReconnectResult.InvalidClientID:
                        {
                            localStorage.removeItem(LocalStorageKey.SessionName);
                            location.reload();
                        }
                }
            });
        }
        else if (!isPlayerRef.current && !requestedHostSessionRef.current) {
            requestedHostSessionRef.current = true;
            socket.emit(HostSocket.Connect, getClientID());
        }
    }

    const handleDisconnect = () => {
        if (!localStorage[LocalStorageKey.SessionName]) {
            requestedHostSessionRef.current = false;
        }
    }

    const handleEnableDebugMode = () => {
        setDebugMode(true);
    }

    const handleUpdateSpectatorStatus = (isSpectator: boolean) => {
        setIsSpectator(isSpectator);
    }

    const handleCancelGame = (serverCrashed?: boolean) => {
        if (serverCrashed && (sessionStateRef.current > SessionState.Lobby)) {
            alert("The jparty! server just crashed. Your game progress is lost. We apologize!");
        }

        location.reload();
    }

    const handleUpdateSessionName = (sessionName: string) => {
        setSessionName(sessionName);
        localStorage.setItem(LocalStorageKey.SessionName, sessionName);
        updateQASessionName(sessionName);
    }

    const handleUpdateSession = (sessionUpdate: SessionUpdate) => {
        handleUpdateSpotlightResponderID(sessionUpdate.spotlightResponderID);
        handleUpdateSessionState(sessionUpdate.state);
        handleUpdateSessionPlayers(sessionUpdate.players);
    }

    const handleUpdateSignatures = (updatedSignatures: Signatures, canvasPath?: any[]) => {
        setSignatures(signatures => ({ ...signatures, ...updatedSignatures }));

        if (canvasPath) {
            setSignatureCanvasPath(canvasPath);
        }
    }

    const handleUpdatePlayerResponses = (playerID: SocketID, responses: PlayerResponses) => {
        setSessionPlayers(sessionPlayers => {
            if (!sessionPlayers[playerID]) {
                return sessionPlayers;
            }

            return { ...sessionPlayers, [playerID]: { ...sessionPlayers[playerID], responses: responses } as Player };
        });
    }

    const handleUpdateSessionState = (sessionState: SessionState) => {
        setSessionState(sessionState);
    }

    const handleUpdateSessionPlayers = (sessionPlayers: SessionPlayers) => {
        if (socket.id && sessionPlayers[socket.id]) {
            setIsPlayer(true);
        }

        setSessionPlayers(sessionPlayers);
    }

    const handleUpdateTriviaRound = (triviaRound: TriviaRound) => {
        if (triviaRound) {
            setTriviaRound(TriviaRound.clone(triviaRound));
        }
        else {
            setTriviaRound(undefined);
        }
    }

    const handleUpdateTriviaClue = (categoryIndex: number, clueIndex: number, triviaClue: TriviaClue) => {
        setTriviaRound(triviaRound => {
            if (!triviaRound?.categories[categoryIndex]?.clues[clueIndex]) {
                return triviaRound;
            }

            // screens that are on their way out are still using the old round, so leave it alone and update a copy
            const categories = triviaRound.categories.map(category => ({ ...category, clues: [...category.clues] }));
            const newTriviaRound = TriviaRound.clone({ ...triviaRound, categories: categories } as TriviaRound);

            newTriviaRound.categories[categoryIndex].clues[clueIndex] = TriviaClue.clone(triviaClue);

            // if this was the last clue left, its category and the round need to know that they're complete
            if (triviaClue.completed) {
                newTriviaRound.setClueCompleted(categoryIndex, clueIndex);
            }

            return newTriviaRound;
        });
    }

    const handleSelectClue = (categoryIndex: number, clueIndex: number) => {
        setCategoryIndex(categoryIndex);
        setClueIndex(clueIndex);
    }

    const handleUpdateSpotlightResponderID = (responderID: SocketID) => {
        setSpotlightResponderID(responderID);
    }

    // signatures are sent seperately from the rest of the player data, so put them back together here
    const signedSessionPlayers = useMemo(() => {
        const signedSessionPlayers = cloneSessionPlayers(sessionPlayers);

        for (const player of Object.values(signedSessionPlayers)) {
            player.signatureImageBase64 = signatures[player.publicID]?.imageBase64 || player.signatureImageBase64;
        }

        const ownPlayer = signedSessionPlayers[getOwnPlayerID(signedSessionPlayers) || ""];
        if (ownPlayer) {
            ownPlayer.signatureCanvasPath = signatureCanvasPath;
        }

        return signedSessionPlayers;
    }, [sessionPlayers, signatures, signatureCanvasPath]);

    // everything on screen uses this, so it should only change if something inside of it did
    const context = useMemo<LayoutContextData>(() => ({
        debugMode: debugMode,
        isSpectator: isSpectator,
        isPlayer: isPlayer,
        setIsPlayer: setIsPlayer,
        sessionName: sessionName,
        sessionState: sessionState,
        sessionPlayers: signedSessionPlayers,
        triviaRound: triviaRound,
        categoryIndex: categoryIndex,
        clueIndex: clueIndex,
        spotlightResponderID: spotlightResponderID
    }), [debugMode, isSpectator, isPlayer, sessionName, sessionState, signedSessionPlayers, triviaRound, categoryIndex, clueIndex, spotlightResponderID]);

    return (
        <LayoutContext.Provider value={context}>
            <ConnectionStatusAlert />
            {Screen && <Screen />}
        </LayoutContext.Provider>
    );
}