
import {
    clampVoiceSpeed, getPresetGameSettings, HostServerSocket, HostSocket, HostSocketCallback, isClueYearRangeValid, ServerSocket, ServerSocketMessage,
    SessionState, TriviaGameSettings, TriviaGameSettingsPreset, VoiceType
} from "jparty-shared";
import { generate as generateRandomWord } from "random-words";
import { Socket } from "socket.io";

import { preloadWelcomeVoiceLine, reloadVoiceLines } from "./audio.js";
import { createSession, deleteSession, emitClueYearRangeUpdate, emitGamePreviewUpdate, emitLeaderboardUpdate, emitServerError, emitStateUpdate, emitTriviaRoundUpdate, getSession, joinSessionAsHost, runWithErrorHandling, updateVoiceDuration } from "./session-utils.js";
import { io } from "../controller.js";
import { debugLog, LogCategory, LogVerbosity } from "../misc/log.js";
import { formatText } from "../misc/text-utils.js";

function handleConnect(socket: Socket, clientID: string) {
    // a host that asks for a session twice on the same socket (i.e. a buffered emit that lands right before a second request)
    // should get the session it already has. otherwise we'd strand its first session and generate a second trivia game for no reason
    const existingSessionName = (socket as any).sessionName;
    const existingSession = existingSessionName && getSession(existingSessionName);

    if (existingSession && (existingSession.creatorSocketID === socket.id)) {
        joinSessionAsHost(socket, existingSessionName);
        return;
    }

    let sessionName = "";

    do {
        sessionName = generateRandomWord({ minLength: 3, maxLength: 5 }) as string;
    } while (getSession(sessionName));

    createSession(sessionName, socket.id, clientID);
    joinSessionAsHost(socket, sessionName);

    return generateGamePreview(socket, sessionName);
}

// pre-generate the entire trivia game while we're still in the lobby so the hosts can preview (and re-roll) the round 1 categories
async function generateGamePreview(socket: Socket, sessionName: string) {
    let session = getSession(sessionName);
    if (!session || (session.state !== SessionState.Lobby)) {
        return;
    }

    session.gamePreviewFailed = false;

    let didGenerateGame = false;

    try {
        didGenerateGame = await session.generateTriviaGame(session.triviaGameSettings);
    }
    catch (e) {
        emitServerError(e, socket);

        session.gamePreviewFailed = true;
        emitGamePreviewUpdate(sessionName);
        return;
    }

    if (didGenerateGame) {
        emitGamePreviewUpdate(sessionName);
    }
}

async function handleGenerateGamePreview(socket: Socket, sessionName: string) {
    let session = getSession(sessionName);
    if (!session || (session.state !== SessionState.Lobby)) {
        return;
    }

    if (socket.id !== session.creatorSocketID) {
        return;
    }

    await generateGamePreview(socket, sessionName);
}

function handleUpdateGameSettingsPreset(socket: Socket, sessionName: string, gameSettingsPreset: TriviaGameSettingsPreset) {
    let session = getSession(sessionName);
    if (!session || (session.state !== SessionState.Lobby)) {
        return;
    }

    if (socket.id !== session.creatorSocketID) {
        return;
    }

    if ((gameSettingsPreset !== TriviaGameSettingsPreset.Normal) && (gameSettingsPreset !== TriviaGameSettingsPreset.Party)) {
        return;
    }

    session.triviaGameSettingsPreset = gameSettingsPreset;

    session.setGameSettings(getPresetGameSettings(gameSettingsPreset));

    io.to(Object.keys(session.hosts)).except(socket.id).emit(HostServerSocket.UpdateGameSettingsPreset, gameSettingsPreset, true /* fromServer */);
    emitClueYearRangeUpdate(sessionName);

    // if we have a trivia game already it must have been made with the old preset. discard it and roll a fresh preview
    session.triviaGame = undefined;
    return generateGamePreview(socket, sessionName);
}

function handleUpdateClueYearRange(socket: Socket, sessionName: string, minClueYear: number, maxClueYear: number) {
    let session = getSession(sessionName);
    if (!session || (session.state !== SessionState.Lobby)) {
        return;
    }

    if (socket.id !== session.creatorSocketID) {
        return;
    }

    if (!isClueYearRangeValid(minClueYear, maxClueYear)) {
        return;
    }

    session.setClueYearRange(minClueYear, maxClueYear);

    emitClueYearRangeUpdate(sessionName);

    // the categories we already have were pulled from the old year range. discard them and roll a fresh preview
    session.triviaGame = undefined;
    return generateGamePreview(socket, sessionName);
}

function handleUpdateVoiceType(socket: Socket, sessionName: string, voiceType: VoiceType) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    debugLog(LogCategory.Voice, `updating session (${sessionName}) to use voice type: ${voiceType}`, LogVerbosity.Verbose);

    const didChangeVoice = voiceType !== session.voiceType;

    session.voiceType = voiceType;
    io.to(Object.keys(session.hosts)).emit(HostServerSocket.UpdateVoiceType, voiceType, !process.env.USE_OPENAI_TTS /* modernVoicesDisabled */);

    // everything we've loaded so far was spoken by the old voice
    if (didChangeVoice) {
        reloadVoiceLines(sessionName);
    }
}

function handleUpdateVoiceSpeed(socket: Socket, sessionName: string, voiceSpeed: number) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    voiceSpeed = clampVoiceSpeed(voiceSpeed);

    debugLog(LogCategory.Voice, `updating session (${sessionName}) to use voice speed: ${voiceSpeed}`, LogVerbosity.Verbose);

    session.voiceSpeed = voiceSpeed;
    io.to(Object.keys(session.hosts)).emit(HostServerSocket.UpdateVoiceSpeed, voiceSpeed);
}

function handleUpdateVoiceDuration(socket: Socket, sessionName: string, voiceLine: string, durationSec: number) {
    let session = getSession(sessionName);
    if (!session || socket.id !== session.creatorSocketID) {
        return;
    }

    debugLog(LogCategory.Voice, `got a new duration of ${durationSec} seconds for current voice line: "${session.currentVoiceLine}"`, LogVerbosity.VeryVerbose);

    updateVoiceDuration(sessionName, voiceLine, durationSec * 1000);
}

function handleAttemptSpectate(socket: Socket, sessionName: string, clientID: string) {
    sessionName = formatText(`${sessionName}`.toLowerCase());

    let session = getSession(sessionName);
    if (!session) {
        socket.emit(ServerSocket.Message, new ServerSocketMessage(`Couldn't find a session named: ${sessionName}`, true));
        return;
    }

    if (Object.keys(session.hosts).includes(socket.id)) {
        socket.emit(ServerSocket.Message, new ServerSocketMessage(`Already a host in session: ${sessionName}`, true));
        return;
    }

    // we're moving to a new session. make sure our current session knows we're leaving
    const previousSessionName = (socket as any).sessionName;
    if (previousSessionName && (previousSessionName !== sessionName)) {
        handleLeaveSession(socket, previousSessionName);
        socket.leave(previousSessionName);
    }

    session.connectHost(socket.id, clientID);
    joinSessionAsHost(socket, sessionName);

    socket.emit(ServerSocket.Message, new ServerSocketMessage(`Joined session: ${sessionName} as spectator`));
}

function handleLeaveSession(socket: Socket, sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    debugLog(LogCategory.ClientConnection, `socket ID (${socket.id}) is leaving session: ${session.name}`, LogVerbosity.Verbose);

    session.disconnectHost(socket.id);

    if (socket.id === session.creatorSocketID) {
        deleteSession(sessionName);
        socket.broadcast.to(sessionName).emit(ServerSocket.CancelGame);
    }
}

async function handleGenerateCustomGame(socket: Socket, sessionName: string, gameSettings: TriviaGameSettings, callback: HostSocketCallback[HostSocket.GenerateCustomGame]) {
    if (typeof callback !== "function") {
        return;
    }

    let session = getSession(sessionName);
    if (!session || (session.state !== SessionState.Lobby)) {
        return;
    }

    if (socket.id !== session.creatorSocketID) {
        return;
    }

    // gameSettings arrives as a plain object from a client we can't trust. rebuild it as a real
    // TriviaGameSettings and validate it server-side before generating anything with it
    let cleanGameSettings: TriviaGameSettings;

    try {
        cleanGameSettings = TriviaGameSettings.clone(gameSettings);

        if (cleanGameSettings.isInvalid()) {
            throw new Error("invalid custom game settings");
        }
    }
    catch (e) {
        socket.emit(ServerSocket.Message, new ServerSocketMessage("Those custom game settings are invalid", true));
        callback(false);
        return;
    }

    try {
        const didGenerateGame = await session.generateTriviaGame(cleanGameSettings);
        if (!didGenerateGame) {
            callback(false);
            return;
        }
    }
    catch (e) {
        emitServerError(e, socket);
        callback(false);
        return;
    }

    session.triviaGameSettingsPreset = TriviaGameSettingsPreset.Custom;
    session.setGameSettings(cleanGameSettings);

    io.to(Object.keys(session.hosts)).emit(HostServerSocket.UpdateGameSettingsPreset, TriviaGameSettingsPreset.Custom);
    emitClueYearRangeUpdate(sessionName);
    socket.emit(ServerSocket.Message, new ServerSocketMessage("Custom settings were saved successfully"));
    emitTriviaRoundUpdate(sessionName);
    callback(true);
}

function handlePlayAgain(socket: Socket, sessionName: string) {
    let session = getSession(sessionName);
    if (!session || (session.state !== SessionState.GameOver) || (session.currentAnnouncement !== undefined)) {
        return;
    }

    session.resetGame();
    emitStateUpdate(sessionName);
    emitTriviaRoundUpdate(sessionName);

    for (const hostID in session.hosts) {
        const hostSocket = io.sockets.sockets.get(hostID);
        if (hostSocket) {
            emitLeaderboardUpdate(hostSocket);
        }
    }

    io.to(Object.keys(session.hosts)).emit(HostServerSocket.UpdateGameSettingsPreset, session.triviaGameSettingsPreset, true /* fromServer */);
    emitClueYearRangeUpdate(sessionName);

    preloadWelcomeVoiceLine(sessionName);

    return generateGamePreview(socket, sessionName);
}

const handlers: Record<HostSocket, Function> = {
    [HostSocket.Connect]: handleConnect,
    [HostSocket.UpdateGameSettingsPreset]: handleUpdateGameSettingsPreset,
    [HostSocket.UpdateClueYearRange]: handleUpdateClueYearRange,
    [HostSocket.UpdateVoiceType]: handleUpdateVoiceType,
    [HostSocket.UpdateVoiceSpeed]: handleUpdateVoiceSpeed,
    [HostSocket.UpdateVoiceDuration]: handleUpdateVoiceDuration,
    [HostSocket.AttemptSpectate]: handleAttemptSpectate,
    [HostSocket.LeaveSession]: handleLeaveSession,
    [HostSocket.GenerateCustomGame]: handleGenerateCustomGame,
    [HostSocket.GenerateGamePreview]: handleGenerateGamePreview,
    [HostSocket.PlayAgain]: handlePlayAgain
}

export default function handleHostEvent(socket: Socket, event: HostSocket, ...args: any[]) {
    runWithErrorHandling(() => {
        // handle any events that could occur before this host has joined a session
        // (these handlers won't take sessionName as their second param like all the other ones do)
        if ((event === HostSocket.Connect) || (event === HostSocket.AttemptSpectate)) {
            return handlers[event](socket, ...args);
        }

        const sessionName = (socket as any).sessionName;
        return handlers[event](socket, sessionName, ...args);
    }, socket);
}