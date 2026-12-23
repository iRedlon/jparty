
import {
    AttemptReconnectResult, ClientSocket, ClientSocketCallback, getSortedSessionPlayerIDs, HostServerSocket, LeaderboardType,
    ServerSocket, ServerSocketMessage, SessionAnnouncement, SessionState, SessionTimeoutType, SessionUpdate,
    Signatures, SignatureVersions, SocketID, TriviaGameSettingsPreset, VoiceLineType, VoiceType
} from "jparty-shared";

import { Socket } from "socket.io";

import { playVoiceLine } from "./audio.js";
import { getClientPlayers, getClientTriviaClue, getClientTriviaRound } from "./client-view.js";
import { Session } from "./session.js";
import { addNewLeaderboardPlayer, getLeaderboardPlayers, getLeaderboardStats, recordLeaderboardGameStats } from "../api-requests/leaderboard-db.js";
import { io } from "../controller.js";
import { debugLog, formatDebugLog, LogCategory, LogVerbosity } from "../misc/log.js";

// don't let "the man" convince you that 1000 and 60 are magic numbers
const SESSION_EXPIRATION_PERIOD_MS = 10 * 60 * 1000;
const SESSION_EXPIRATION_CHECK_INTERVAL_MS = 1 * 60 * 1000;

// stores every active session on this server
// session names come straight from clients, so this needs to be a map. on a plain object, a name like "__proto__" would resolve to something that isn't a session
export const sessions = new Map<string, Session>();

// every once in a while, check our sessions and delete any stale ones
setInterval(() => {
    for (const [sessionName, session] of sessions) {
        if ((Date.now() - session.lastUpdatedTimeMs) <= SESSION_EXPIRATION_PERIOD_MS) {
            continue;
        }

        const hasConnectedHost = Object.values(session.hosts).some(host => host.connected);
        if (hasConnectedHost || session.getConnectedPlayerIDs().length) {
            session.lastUpdatedTimeMs = Date.now();
            continue;
        }

        io.in(sessionName).emit(ServerSocket.CancelGame);
        deleteSession(sessionName);
    }
}, SESSION_EXPIRATION_CHECK_INTERVAL_MS);

export function createSession(sessionName: string, hostID: string, clientID: string) {
    const session = new Session(sessionName, hostID, clientID);
    sessions.set(sessionName, session);

    // modern masculine is normally the default, but we can't use it if open AI TTS is disabled
    if (!process.env.USE_OPENAI_TTS) {
        session.voiceType = VoiceType.ClassicMasculine;
    }

    return session;
}

export function getSession(sessionName: string) {
    const session = sessions.get(sessionName);
    if (session) {
        session.lastUpdatedTimeMs = Date.now();
    }

    return session;
}

export function deleteSession(sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    session.endGame();
    sessions.delete(sessionName);
}

// whether connecting for the first time or re-connecting, update this client with all the game state it needs
// if this is a re-connect, the goal is to put the client directly back into the flow of the game, as if they never left
// this function is shared by both host and players. we also have seperate join handlers for host and player to do updates specifically for one or the other
// everything here is sent to this client only. it's up to the caller to update the rest of the session if this client joining changed anything for them
export function joinSession(socket: Socket, sessionName: string, signatureVersions: SignatureVersions = {}) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    // hacky way to assign custom properties to a typed object in typescript...
    (socket as any).sessionName = session.name;
    socket.join(session.name);

    socket.emit(ServerSocket.UpdateSessionName, session.name);

    if (session.getCurrentRound() && (session.state !== SessionState.Lobby)) {
        socket.emit(ServerSocket.UpdateTriviaRound, getClientTriviaRound(session.getCurrentRound(), !!session.players[socket.id]));
        socket.emit(ServerSocket.SelectClue, session.categoryIndex, session.clueIndex);
    }

    for (const timeoutType in session.timeoutInfo) {
        emitTimeoutUpdate(sessionName, parseInt(timeoutType), socket);
    }

    if (session.currentAnnouncement !== undefined) {
        socket.emit(HostServerSocket.ShowAnnouncement, session.currentAnnouncement, session.currentVoiceLine);
    }
    else {
        socket.emit(HostServerSocket.HideAnnouncement, true);
    }

    emitStateUpdate(session.name, socket);

    // signatures are by far the biggest thing we send, so they go last to make sure that nothing important is stuck waiting behind them
    emitSignaturesUpdate(session.name, socket, signatureVersions);
}

export function joinSessionAsHost(socket: Socket, sessionName: string, signatureVersions?: SignatureVersions) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    joinSession(socket, sessionName, signatureVersions);

    socket.emit(HostServerSocket.UpdateVoiceType, session.voiceType, !process.env.USE_OPENAI_TTS /* modernVoicesDisabled */);
    socket.emit(HostServerSocket.UpdateVoiceSpeed, session.voiceSpeed);

    socket.emit(ServerSocket.UpdateSpectatorStatus, socket.id !== session.creatorSocketID);

    // leaderboards are only ever displayed in the lobby
    if (session.state === SessionState.Lobby) {
        emitLeaderboardUpdate(socket);
    }

    socket.emit(HostServerSocket.UpdateGameSettingsPreset, session.triviaGameSettingsPreset, true /* fromServer */);
    emitClueYearRangeUpdate(sessionName, socket);
    socket.emit(HostServerSocket.UpdateReadingCategoryIndex, session.readingCategoryIndex);

    if (session.state === SessionState.Lobby) {
        emitGamePreviewUpdate(sessionName, socket);
    }

    if (session.spotlightResponderID) {
        socket.emit(HostServerSocket.RevealClueDecision, session.displayingCorrectAnswer);
    }
    else {
        const numSubmittedResponders = session.getNumSubmittedResponders();
        const numResponders = session.currentResponderIDs.length;
        socket.emit(HostServerSocket.UpdateNumSubmittedResponders, numSubmittedResponders, numResponders);
    }

    debugLog(LogCategory.ClientConnection, `host socket ID (${socket.id}) joined session: ${session.name}`, LogVerbosity.VeryVerbose);
}

export function joinSessionAsPlayer(socket: Socket, sessionName: string, signatureVersions?: SignatureVersions) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    session.updatePlayerNetwork(socket.id);
    joinSession(socket, session.name, signatureVersions);

    // if the session is waiting for a clue selection, and this newly joined player is the only one here... they need to select a clue
    if (!session.currentAnnouncement && (session.state === SessionState.PromptClueSelection) && (session.getConnectedPlayerIDs().length === 1)) {
        session.resetClueSelection();
        session.promptClueSelection();

        if (session.hasNewClueSelector()) {
            playVoiceLine(sessionName, VoiceLineType.ClueSelectorChanged);
        }
    }

    // check if this player needs to become the game starter
    session.promptGameStarter();

    // this player's socket ID may have changed, so everyone else needs to hear about it too
    emitStateUpdate(session.name);

    debugLog(LogCategory.ClientConnection, `player socket ID (${socket.id}) joined session: ${session.name}`, LogVerbosity.VeryVerbose);
}

export function handleDisconnect(socket: Socket, isLeaving: boolean = false) {
    const sessionName = (socket as any).sessionName;

    try {
        let session = getSession(sessionName);
        if (!session) {
            return;
        }

        const isPlayer = !!(session.players[socket.id]);

        if (isPlayer) {
            session.disconnectPlayer(socket.id);

            // if this player was the last one holding a pending action window closed, it can open for everyone else now
            attemptAccelerateWindowOpen(session.name);

            if (isLeaving) {
                releasePlayerDuties(session, socket.id);
                attemptFinishResponseWindow(session);
            }
            else {
                // players drop out for a second or two all the time. don't take anything away from them unless they're really gone
                const clientID = session.players[socket.id].clientID;
                setTimeout(() => handlePlayerAway(sessionName, clientID), Session.PLAYER_AWAY_DURATION_MS + 100);
            }

            emitStateUpdate(session.name);
        }
        else {
            session.disconnectHost(socket.id);
        }

        debugLog(LogCategory.ClientConnection, `socket ID (${socket.id}) disconnected from session: ${session.name}`, LogVerbosity.VeryVerbose);
    }
    catch (e) {
        emitServerError(e, socket, sessionName);
    }
}

function releasePlayerDuties(session: Session, playerID: SocketID) {
    const releasedClueSelection = session.releasePlayerDuties(playerID);

    // the selection changed hands without a clue being played, so let everyone know whose turn it is now
    if (releasedClueSelection) {
        playVoiceLine(session.name, VoiceLineType.ClueSelectorChanged);
    }
}

// a player just left, and they may have been the only one that everybody was still waiting on
function attemptFinishResponseWindow(session: Session) {
    if (session.canFinishResponseWindow()) {
        // restarting a timeout back to 0 is meant to immediately trigger its callback
        session.restartTimeout(SessionTimeoutType.ResponseWindow, 0);
    }
}

function handlePlayerAway(sessionName: string, clientID: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    const playerID = session.getPlayerIDByClientID(clientID);
    if (!playerID || !session.isPlayerAway(playerID)) {
        return;
    }

    try {
        releasePlayerDuties(session, playerID);
        attemptFinishResponseWindow(session);
        emitStateUpdate(sessionName);
    }
    catch (e) {
        emitServerError(e, undefined, sessionName);
    }
}

export function handleAttemptReconnect(socket: Socket, sessionName: string, clientID: string, signatureVersions: SignatureVersions, callback: ClientSocketCallback[ClientSocket.AttemptReconnect]) {
    if (typeof callback !== "function") {
        return;
    }

    debugLog(LogCategory.ClientConnection, `socket ID (${socket.id}), client ID (${clientID}), attempting to reconnect to session: ${sessionName}`, LogVerbosity.VeryVerbose);

    try {
        const result = attemptReconnectInternal(socket, sessionName, clientID, signatureVersions || {});
        debugLog(LogCategory.ClientConnection, `finished reconnection attempt with result: ${AttemptReconnectResult[result]}`, LogVerbosity.VeryVerbose);
        callback(result);
    }
    catch (e) {
        emitServerError(e, socket, sessionName);
    }
}

function attemptReconnectInternal(socket: Socket, sessionName: string, clientID: string, signatureVersions: SignatureVersions) {
    let session = getSession(sessionName);
    if (!session) {
        return AttemptReconnectResult.StaleSession;
    }

    // we don't know whether this client was a host or player, so try both starting with host
    const hostResult = session.attemptReconnectHost(socket.id, clientID);

    if ((hostResult === AttemptReconnectResult.HostSuccess) || (hostResult === AttemptReconnectResult.AlreadyConnected)) {
        joinSessionAsHost(socket, sessionName, signatureVersions);
        return hostResult;
    }

    // this client wasn't a host... maybe they're a player. if not, then it turns out they were neither!
    return attemptReconnectPlayer(socket, sessionName, clientID, signatureVersions);
}

export function attemptReconnectPlayer(socket: Socket, sessionName: string, clientID: string, signatureVersions: SignatureVersions = {}) {
    let session = getSession(sessionName);
    if (!session) {
        return AttemptReconnectResult.StaleSession;
    }

    const oldPlayerID = session.getPlayerIDByClientID(clientID);
    const result = session.attemptReconnectPlayer(socket.id, clientID);

    if (result === AttemptReconnectResult.PlayerSuccess) {
        // if this player's previous socket still seems to be connected, it's either dead or open in another tab
        if (oldPlayerID) {
            io.sockets.sockets.get(oldPlayerID)?.disconnect(true);
        }

        joinSessionAsPlayer(socket, sessionName, signatureVersions);
    }
    else if (result === AttemptReconnectResult.AlreadyConnected) {
        // this player never left, so there's nothing here that anyone else needs to know about
        session.updatePlayerNetwork(socket.id);
        joinSession(socket, sessionName, signatureVersions);
    }

    return result;
}

export function startPositionChangeAnimation(sessionName: string) {
    // for each player, a CSS variable based on that player's positionChange property is set to define their animation distance
    // after the animation is complete, we need to reset that positionChange property so the animation doesn't kick off everytime the scoreboard renders

    emitStateUpdate(sessionName);

    // in CSS this animation takes 1 second. we give it a generous amount of padding to account for network latency/rendering time/etc.
    const POSITION_CHANGE_ANIMATION_DURATION_MS = 2000;
    setTimeout(() => runWithErrorHandling(() => {
        let session = getSession(sessionName);
        if (!session) {
            return;
        }

        session.updatePlayerPositionChanges([]);
        emitStateUpdate(sessionName);
    }, undefined, sessionName), POSITION_CHANGE_ANIMATION_DURATION_MS);
}

// if the database is having a rough time, don't let it hold up the end of the game for any longer than this
const MAX_LEADERBOARD_UPDATE_WAIT_MS = 2000;

export async function updateLeaderboard(sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    if (!process.env.DEBUG_MODE && (session.triviaGameSettingsPreset !== TriviaGameSettingsPreset.Normal)) {
        return;
    }

    // scores are final now, so it's too late to reverse any decisions
    session.clearPlayerClueDecisions();

    // decide what we're going to save up front. it might take a while, and it can't be affected by a player leaving or a new game starting in the meantime
    const moneyEarned = Object.values(session.players).reduce((total, player) => total + Math.max(player.score, 0), 0);
    const leaderboardPlayers = getSortedSessionPlayerIDs(session.players)
        .map(playerID => session.players[playerID])
        .filter(player => player.qualifiesForLeaderboard())
        .map(player => ({ player: player, name: player.name, score: player.score }));

    const finishedGame = session.triviaGame;
    const isSameGame = () => (getSession(sessionName) === session) && (session.triviaGame === finishedGame);

    const addLeaderboardPlayers = async () => {
        // these need to be added one at a time, from highest to lowest score, so that nobody claims a spot that's about to be taken from them
        for (const { player, name, score } of leaderboardPlayers) {
            const claimedSpot = await addNewLeaderboardPlayer(name, score, sessionName);

            if (isSameGame()) {
                player.claimedLeaderboardSpot = claimedSpot;
            }
        }
    }

    const updatePromise = Promise.all([recordLeaderboardGameStats(moneyEarned), addLeaderboardPlayers()])
        .then(() => {
            // if this took too long, the scoreboard is already on screen
            if (isSameGame() && (session.state === SessionState.GameOver)) {
                emitStateUpdate(sessionName);
            }
        })
        .catch(e => console.error(e));

    let timeout;
    await Promise.race([updatePromise, new Promise(resolve => timeout = setTimeout(resolve, MAX_LEADERBOARD_UPDATE_WAIT_MS))]);
    clearTimeout(timeout);
}

export function updateVoiceDuration(sessionName: string, voiceLine: string, durationMs: number) {
    let session = getSession(sessionName);
    if (!session || voiceLine !== session.currentVoiceLine) {
        return;
    }

    if (!durationMs) {
        session.currentVoiceLineFinished = true;
    }

    if (session.currentAnnouncement !== undefined) {
        const minRemainingMs = session.getMinAnnouncementDurationMs() - session.getTimeoutElapsedMs(SessionTimeoutType.Announcement);
        restartTimeout(sessionName, SessionTimeoutType.Announcement, Math.max(durationMs, minRemainingMs, 0));
    }

    if (session.timeoutInfo[SessionTimeoutType.ReadingClueDecision]) {
        const revealedAllPlayDecisions = session.getCurrentClue()?.isAllPlayClue() && session.displayingCorrectAnswer;
        const readingPadMs = revealedAllPlayDecisions ? Session.ALL_PLAY_DECISION_READING_PAD_MS : 0;
        const minRemainingMs = session.getRevealClueDecisionDurationMs() - session.getTimeoutElapsedMs(SessionTimeoutType.ReadingClueDecision);

        restartTimeout(sessionName, SessionTimeoutType.ReadingClueDecision, Math.max(durationMs + readingPadMs, minRemainingMs, 0));
    }

    switch (session.state) {
        case SessionState.ReadingCategoryNames:
            restartTimeout(sessionName, SessionTimeoutType.ReadingCategoryName, durationMs);
            break;
        case SessionState.ReadingClueSelection:
            restartTimeout(sessionName, SessionTimeoutType.ReadingClueSelection, durationMs);
            break;
        case SessionState.ReadingClue:
            restartTimeout(sessionName, SessionTimeoutType.ReadingClue, durationMs);
            break;
    }
}

export function startTimeout(sessionName: string, timeoutType: SessionTimeoutType, callback: () => unknown) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    session.startTimeout(timeoutType, () => runWithErrorHandling(callback, undefined, sessionName));

    emitTimeoutUpdate(sessionName, timeoutType);
}

export function stopTimeout(sessionName: string, timeoutType: SessionTimeoutType) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    session.stopTimeout(timeoutType);
}

export function restartTimeout(sessionName: string, timeoutType: SessionTimeoutType, newDurationMs: number) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    session.restartTimeout(timeoutType, newDurationMs);

    emitTimeoutUpdate(sessionName, timeoutType);
}

function emitTimeoutUpdate(sessionName: string, timeoutType: SessionTimeoutType, socket?: Socket) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    const timeoutInfo = session.timeoutInfo[timeoutType];
    if (!timeoutInfo) {
        return;
    }

    const displayTimeout = (timeoutType === SessionTimeoutType.BuzzWindow) || (timeoutType === SessionTimeoutType.ResponseWindow);

    if (displayTimeout) {
        const displayWindow = session.getTimeoutDisplayWindowMs(timeoutType);
        if (displayWindow) {
            (socket || io.in(session.name)).emit(ServerSocket.StartTimeout, timeoutType, displayWindow.openTimeMs, displayWindow.closeTimeMs, session.windowID);
        }
    }
}

export function attemptAccelerateWindowOpen(sessionName: string) {
    let session = getSession(sessionName);
    if (!session || !session.isWindowAckWaitFinished()) {
        return;
    }

    const timeoutType = session.finishWindowAckWait();
    if ((timeoutType === undefined) || !session.timeoutInfo[timeoutType]) {
        return;
    }

    const newOpenTimeMs = Date.now() + session.getWindowOpenPadMs(timeoutType);

    if (timeoutType === SessionTimeoutType.BuzzWindow) {
        if (newOpenTimeMs >= session.buzzWindowOpenTimeMs) {
            return;
        }

        session.buzzWindowOpenTimeMs = newOpenTimeMs;
    }
    else if (timeoutType === SessionTimeoutType.ResponseWindow) {
        if (newOpenTimeMs >= session.responseWindowOpenTimeMs) {
            return;
        }

        session.responseWindowOpenTimeMs = newOpenTimeMs;
    }
    else {
        return;
    }

    debugLog(LogCategory.Timeout, `every potential responder confirmed ${SessionTimeoutType[timeoutType]}. accelerating its open time`, LogVerbosity.VeryVerbose);

    // restarting the timeout re-emits the updated window schedule to every client
    const displayWindow = session.getTimeoutDisplayWindowMs(timeoutType);
    if (displayWindow) {
        restartTimeout(sessionName, timeoutType, (displayWindow.closeTimeMs - Date.now()) + session.getWindowCloseSlackMs());
    }
}

export function showAnnouncement(sessionName: string, announcement: SessionAnnouncement, callback: Function, voiceDelayMs: number = 0) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    session.setCurrentAnnouncement(announcement);
    playVoiceLine(sessionName, VoiceLineType.Announcement, voiceDelayMs);

    io.in(sessionName).emit(HostServerSocket.ShowAnnouncement, announcement, session.currentVoiceLine);

    startTimeout(sessionName, SessionTimeoutType.Announcement, () => {
        let session = getSession(sessionName);
        if (!session) {
            return;
        }

        stopTimeout(sessionName, SessionTimeoutType.Announcement);

        const forceHideAnnouncement = announcement === SessionAnnouncement.GameOver;
        io.in(sessionName).emit(HostServerSocket.HideAnnouncement, forceHideAnnouncement);

        // hosts wait for the next state update before they hide it, so make sure they get one even if nothing has changed
        session.sentStateUpdates.clear();

        session.setCurrentAnnouncement(undefined);

        callback();
    });
}

// a client that switched from host to player is only treated as a player from then on
function getHostOnlyIDs(session: Session) {
    return Object.keys(session.hosts).filter(hostID => !session.players[hostID]);
}

// update every client in this session, or just one of them if a socket is provided
export function emitStateUpdate(sessionName: string, socket?: Socket) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    const getSessionUpdate = (viewingPlayerID?: SocketID): SessionUpdate => {
        return { state: session.state, spotlightResponderID: session.spotlightResponderID, players: getClientPlayers(session.players, viewingPlayerID) };
    }

    if (socket) {
        socket.emit(ServerSocket.UpdateSession, getSessionUpdate(session.players[socket.id] ? socket.id : undefined));

        // this client may be ahead of everyone else now, so we can't make any assumptions about what they have
        session.sentStateUpdates.clear();
        return;
    }

    const previousUpdates = session.sentStateUpdates;
    session.sentStateUpdates = new Map();

    // this gets called any time that something might have changed. it often turns out that nothing did, and phones shouldn't have to deal with that
    const emitIfChanged = (clientIDs: SocketID[], sessionUpdate: SessionUpdate) => {
        const key = clientIDs.join();
        const serializedUpdate = JSON.stringify(sessionUpdate);

        session.sentStateUpdates.set(key, serializedUpdate);

        if (previousUpdates.get(key) !== serializedUpdate) {
            io.to(clientIDs).emit(ServerSocket.UpdateSession, sessionUpdate);
        }
    }

    const hostIDs = getHostOnlyIDs(session);
    if (hostIDs.length) {
        emitIfChanged(hostIDs, getSessionUpdate());
    }

    for (const playerID in session.players) {
        emitIfChanged([playerID], getSessionUpdate(playerID));
    }
}

// send a client every signature that it doesn't already have
export function emitSignaturesUpdate(sessionName: string, socket: Socket, signatureVersions: SignatureVersions) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    const signatures: Signatures = {};
    for (const player of Object.values(session.players)) {
        if (player.signatureVersion && (player.signatureVersion !== signatureVersions[player.publicID])) {
            signatures[player.publicID] = { version: player.signatureVersion, imageBase64: player.signatureImageBase64 };
        }
    }

    // nobody but the player who drew a signature needs its canvas path, which allows them to keep editing it
    const player = session.players[socket.id];
    const canvasPath = (player && signatures[player.publicID]) ? player.signatureCanvasPath : undefined;

    if (Object.keys(signatures).length) {
        socket.emit(ServerSocket.UpdateSignatures, signatures, canvasPath);
    }
}

// one player just changed their signature
export function broadcastSignature(sessionName: string, playerID: SocketID) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    const player = session.players[playerID];
    if (!player) {
        return;
    }

    const signatures: Signatures = { [player.publicID]: { version: player.signatureVersion, imageBase64: player.signatureImageBase64 } };

    io.in(sessionName).except(playerID).emit(ServerSocket.UpdateSignatures, signatures);
    io.to(playerID).emit(ServerSocket.UpdateSignatures, signatures, player.signatureCanvasPath);
}

// a player is in the middle of typing. only the host screens display that, so don't bother the other players with it
export function emitPlayerResponsesUpdate(sessionName: string, playerID: SocketID) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    const player = session.players[playerID];
    if (!player) {
        return;
    }

    const hostIDs = getHostOnlyIDs(session);
    if (hostIDs.length) {
        io.to(hostIDs).emit(HostServerSocket.UpdatePlayerResponses, playerID, player.responses);
    }
}

export function emitTriviaRoundUpdate(sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    const currentRound = session.getCurrentRound();
    const hostIDs = getHostOnlyIDs(session);
    const playerIDs = Object.keys(session.players);

    // emitting to an empty list of rooms would send this to every client on the server
    if (hostIDs.length) {
        io.to(hostIDs).emit(ServerSocket.UpdateTriviaRound, getClientTriviaRound(currentRound, false));
    }

    if (playerIDs.length) {
        io.to(playerIDs).emit(ServerSocket.UpdateTriviaRound, getClientTriviaRound(currentRound, true));
    }

    session.sentTriviaRound = currentRound;
}

// a clue was just selected. there's no need to send the whole board again if that's the only thing about it that changed
export function emitCurrentClueUpdate(sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    const clue = session.getCurrentClue();

    // everyone is still on the previous round's board
    if (!clue || (session.sentTriviaRound !== session.getCurrentRound())) {
        emitTriviaRoundUpdate(sessionName);
        return;
    }

    const hostIDs = getHostOnlyIDs(session);
    const playerIDs = Object.keys(session.players);

    if (hostIDs.length) {
        io.to(hostIDs).emit(ServerSocket.UpdateTriviaClue, session.categoryIndex, session.clueIndex, getClientTriviaClue(clue, false));
    }

    if (playerIDs.length) {
        io.to(playerIDs).emit(ServerSocket.UpdateTriviaClue, session.categoryIndex, session.clueIndex, getClientTriviaClue(clue, true));
    }
}

export function emitClueYearRangeUpdate(sessionName: string, socket?: Socket) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    const { minClueYear, maxClueYear } = session.triviaGameSettings;

    if (socket) {
        socket.emit(HostServerSocket.UpdateClueYearRange, minClueYear, maxClueYear);
    }
    else {
        io.to(Object.keys(session.hosts)).emit(HostServerSocket.UpdateClueYearRange, minClueYear, maxClueYear);
    }
}

export function emitGamePreviewUpdate(sessionName: string, socket?: Socket) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    let categoryNames = undefined;

    if (session.triviaGame) {
        categoryNames = session.triviaGame.rounds[0].categories.map(category => category.name);
    }
    else if (session.gamePreviewFailed) {
        categoryNames = [];
    }

    if (socket) {
        socket.emit(HostServerSocket.UpdateGamePreview, categoryNames);
    }
    else {
        io.to(Object.keys(session.hosts)).emit(HostServerSocket.UpdateGamePreview, categoryNames);
    }
}

export async function emitLeaderboardUpdate(socket: Socket) {
    await Promise.all(Object.values(LeaderboardType).flatMap(type => [
        getLeaderboardPlayers(type).then(players => socket.emit(HostServerSocket.UpdateLeaderboardPlayers, type, players)),
        getLeaderboardStats(type).then(stats => socket.emit(HostServerSocket.UpdateLeaderboardStats, type, stats))
    ]));
}

// an error in one session should never affect any of the others. this handles errors from both regular and async callbacks,
// so an async function that nobody is awaiting needs to be run through here. otherwise its errors would go completely unhandled
export function runWithErrorHandling<T>(callback: () => T, socket?: Socket, sessionName?: string): T | undefined {
    const handleError = (e: unknown) => {
        // recovering from an error can fail too
        try {
            emitServerError(e, socket, sessionName);
        }
        catch (recoveryError) {
            console.error(recoveryError);
        }
    }

    try {
        const result = callback();
        if (result instanceof Promise) {
            result.catch(handleError);
        }

        return result;
    }
    catch (e) {
        handleError(e);
    }
}

export function emitServerError(error: any, socket?: Socket, sessionName?: string) {
    console.error(error);

    if (socket) {
        socket.emit(ServerSocket.Message, new ServerSocketMessage((error as Error).message, true));
    }

    sessionName = sessionName || (socket as any)?.sessionName as string;

    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    if (process.env.NODE_ENV === "production") {
        console.log(formatDebugLog(`error was caught in session: ${sessionName}`));
        console.log(session);
    }

    io.to(Object.keys(session.hosts)).emit(ServerSocket.Message, new ServerSocketMessage((error as Error).message, true));

    // if an uncaught exception occured during a game in progress, try to put this session back into a stable state and hope for the best
    if ((session.state > SessionState.Lobby) && (session.state !== SessionState.GameOver)) {
        session.forcePromptClueSelection();
        emitStateUpdate(sessionName);

        if (session.hasNewClueSelector()) {
            // we're already recovering from an error, and it may have come from the voice line itself. don't let another one take down the server
            try {
                playVoiceLine(sessionName, VoiceLineType.ClueSelectorChanged);
            }
            catch (e) {
                console.error(e);
            }
        }
    }
}