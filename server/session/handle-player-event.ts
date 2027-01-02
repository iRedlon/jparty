
import {
    ActionResult, AudioType, HostServerSocket, PlayerResponseType, PlayerSocket, PlayerSocketCallback, PlayerState, ServerSocket, ServerSocketMessage,
    SessionAnnouncement, SessionState, SessionTimeoutType, SignatureStroke, SocketID, TriviaClueBonus, TriviaClueDecision, VoiceLineType
} from "jparty-shared";
import { Socket } from "socket.io";

import { playAudio, playVoiceLine, preloadClueVoiceLine } from "./audio.js";
import { generateGamePreview } from "./handle-host-event.js";
import { Session } from "./session.js";
import { TelemetryEvent, sendPlayerPlayedEvent, sendTelemetryEvent } from "../misc/telemetry.js";
import {
    attemptAccelerateWindowOpen, attemptReconnectPlayer, broadcastSignature, emitCurrentClueUpdate, emitPlayerResponsesUpdate, emitServerError, emitStateUpdate,
    emitTriviaRoundUpdate, getSession, handleDisconnect, joinSessionAsPlayer, restartTimeout, runWithErrorHandling, showAnnouncement,
    startPositionChangeAnimation, startTimeout, stopTimeout, updateLeaderboard
} from "./session-utils.js";
import { io } from "../controller.js";
import { debugLog, LogCategory, LogVerbosity } from "../misc/log.js";
import { formatText, validatePlayerName } from "../misc/text-utils.js";

// used any time we want to make sure a voice line waits for the end of a sound effect before starting
const VOICE_DELAY_MS = 1000;
const WAGER_BONUS_VOICE_DELAY_MS = 1250;
const ALL_WAGER_VOICE_DELAY_MS = 1000;

const ALL_WAGER_CLUE_DELAY_MS = 2000;

// let the board get out of the way, so that we name a category just as it shows up on screen
const CLUE_SELECTION_VOICE_DELAY_MS = 750;

function handleConnect(socket: Socket, sessionName: string, clientID: string, playerName: string, callback: PlayerSocketCallback[PlayerSocket.Connect]) {
    if (typeof callback !== "function") {
        return;
    }

    sessionName = formatText(sessionName.toLowerCase());
    playerName = formatText(playerName.toLowerCase());

    let session = getSession(sessionName);
    if (!session) {
        socket.emit(ServerSocket.Message, new ServerSocketMessage(`Couldn't find a session named: ${sessionName}`, true));

        // reset session name, don't reset player name
        callback(true, false);
        return;
    }

    const playerNameValidationResults = validatePlayerName(playerName);

    if (!playerNameValidationResults.isValid) {
        socket.emit(ServerSocket.Message, new ServerSocketMessage(`That player name is invalid. Reason: ${playerNameValidationResults.invalidReason}`, true));

        // reset player name, don't reset session name
        callback(false, true);
        return;
    }

    if (session.getPlayerIDByClientID(clientID)) {
        // this client is already a player here. let them pick up where they left off instead of leaving a duplicate of themselves behind
        attemptReconnectPlayer(socket, sessionName, clientID);
        session.players[socket.id].name = playerName;
        session.players[socket.id].queuedForDeletion = false;
    }
    else {
        session.connectPlayer(socket.id, clientID, playerName);
        joinSessionAsPlayer(socket, sessionName);

        // this player missed the start of the game, so they haven't been counted yet
        if ((session.state !== SessionState.Lobby) && (session.state !== SessionState.GameOver)) {
            sendPlayerPlayedEvent(sessionName, clientID);
        }
    }

    emitStateUpdate(sessionName);

    sendTelemetryEvent(TelemetryEvent.PlayerJoined, sessionName);

    // reset both session and player name
    callback(true, true);
}

function handleLeaveSession(socket: Socket, sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    if (session.players[socket.id]) {
        sendTelemetryEvent(TelemetryEvent.PlayerLeft, sessionName);
    }

    handleDisconnect(socket, true);
    session.deletePlayer(socket.id);
    emitStateUpdate(sessionName);
}

function handleUpdateSignature(socket: Socket, sessionName: string, imageBase64: string, canvasPath: any[]) {
    let session = getSession(sessionName);
    if (!session) {
        return false;
    }

    session.updatePlayerSignature(socket.id, imageBase64, canvasPath);
    broadcastSignature(sessionName, socket.id);
    return true;
}

function handleUpdateSignatureStroke(socket: Socket, sessionName: string, stroke: SignatureStroke) {
    let session = getSession(sessionName);
    const player = session?.players[socket.id];
    if (!session || !player) {
        return;
    }

    io.to(Object.keys(session.hosts)).volatile.emit(HostServerSocket.UpdateSignatureStroke, player.publicID, stroke);
}

async function handleGenerateGamePreview(socket: Socket, sessionName: string) {
    let session = getSession(sessionName);
    if (!session || (session.state !== SessionState.Lobby)) {
        return false;
    }

    // every player can do this, so don't let them interrupt each other
    if (session.pendingTriviaGame) {
        return false;
    }

    await generateGamePreview(socket, sessionName);
    return true;
}

async function handleStartGame(socket: Socket, sessionName: string) {
    let session = getSession(sessionName);
    if (!session || (session.state !== SessionState.Lobby)) {
        return false;
    }

    // only one player gets the start button
    if (socket.id !== session.gameStarterID) {
        return false;
    }

    try {
        await session.prepareTriviaGame();
    }
    catch (e) {
        emitServerError(e, socket);
        return false;
    }

    // a lot could have happened while we were waiting. most importantly, somebody else could have started the game already
    if ((getSession(sessionName) !== session) || (session.state !== SessionState.Lobby)) {
        return false;
    }

    emitTriviaRoundUpdate(sessionName);

    session.gameStartTimeMs = Date.now();
    session.gameCount++;

    debugLog(LogCategory.Session, `started game #${session.gameCount} with ${session.getConnectedPlayerIDs().length} player(s) in session: ${sessionName}`, LogVerbosity.Normal);

    sendTelemetryEvent(TelemetryEvent.GameStarted, sessionName, {
        num_players: session.getConnectedPlayerIDs().length,
        session_duration_sec: session.getSessionDurationSec(),
        session_game_count: session.gameCount
    });

    for (const playerID of session.getConnectedPlayerIDs()) {
        sendPlayerPlayedEvent(sessionName, session.players[playerID].clientID);
    }

    startReadingCategoryNames(sessionName);

    const didForceSelectFinalClue = attemptForceSelectFinalClue(sessionName);
    if (!didForceSelectFinalClue) {
        recursiveReadCategoryName(sessionName);
    }

    return true;
}

export function startReadingCategoryNames(sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    session.readCategoryNames();

    // start with an empty board. each category is revealed once we're done reading its name aloud
    io.to(Object.keys(session.hosts)).emit(HostServerSocket.UpdateReadingCategoryIndex, session.readingCategoryIndex);
    emitStateUpdate(sessionName);
}

export function recursiveReadCategoryName(sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    const currentRound = session.getCurrentRound();
    if (!currentRound) {
        return;
    }

    // we're done reading category names
    if (session.readingCategoryIndex >= currentRound.settings.numCategories) {
        session.resetClueSelection();
        session.promptClueSelection(true);

        playVoiceLine(sessionName, VoiceLineType.ClueSelectorChanged);
        emitStateUpdate(sessionName);
        return;
    }

    playVoiceLine(sessionName, (session.readingCategoryIndex < 0) ? VoiceLineType.IntroduceCategories : VoiceLineType.ReadCategoryName);
    startTimeout(sessionName, SessionTimeoutType.ReadingCategoryName, () => {
        let session = getSession(sessionName);
        if (!session) {
            return;
        }

        // we just finished saying this category's name aloud, so now it can be revealed (nothing is revealed after the introduction)
        io.to(Object.keys(session.hosts)).emit(HostServerSocket.UpdateReadingCategoryIndex, session.readingCategoryIndex);
        session.readingCategoryIndex++;

        recursiveReadCategoryName(sessionName);
    });
}

function promptResponse(sessionName: string, responseType: PlayerResponseType, ...responderIDs: SocketID[]) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    session.promptResponse(responseType, ...responderIDs);

    // don't make everyone sit through a response window that nobody can respond to
    if (!session.hasResponders()) {
        runWithErrorHandling(() => finishResponseWindow(sessionName), undefined, sessionName);
        return;
    }

    startTimeout(sessionName, SessionTimeoutType.ResponseWindow, () => finishResponseWindow(sessionName));

    io.to(Object.keys(session.hosts)).emit(HostServerSocket.UpdateNumSubmittedResponders, 0, responderIDs.length);

    emitStateUpdate(sessionName);

    attemptAccelerateWindowOpen(sessionName);
}

function readClue(sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    // turn off the client timer while we wait for the clue to be read aloud
    io.in(sessionName).emit(ServerSocket.StopTimeout);

    const readClueAloud = () => {
        let session = getSession(sessionName);
        if (!session) {
            return;
        }

        session.readClue();
        emitStateUpdate(sessionName);

        playVoiceLine(sessionName, VoiceLineType.ReadClue);

        startTimeout(sessionName, SessionTimeoutType.ReadingClue, () => {
            let session = getSession(sessionName);
            if (!session) {
                return;
            }

            session.stopTimeout(SessionTimeoutType.ReadingClue);

            if (session.getCurrentClue()?.bonus === TriviaClueBonus.None) {
                displayTossupClue(sessionName);
            }
            else {
                // this must be a special clue, like an all play or wager. in any case, we expect our current responder IDs to have been updated already
                promptResponse(sessionName, PlayerResponseType.Clue, ...session.currentResponderIDs);
            }
        });
    }

    const clue = session.getCurrentClue();

    if (clue?.bonus === TriviaClueBonus.AllWager) {
        // hosts don't display the clue in this state, so it stays hidden until its sound effect is over
        session.readClueSelection();
        emitStateUpdate(sessionName);

        playVoiceLine(sessionName, VoiceLineType.IntroduceAllWagerClue);

        startTimeout(sessionName, SessionTimeoutType.ReadingClueSelection, () => {
            stopTimeout(sessionName, SessionTimeoutType.ReadingClueSelection);
            playAudio(sessionName, AudioType.AllWagerCategoryRevealed);

            setTimeout(() => {
                let session = getSession(sessionName);
                if (session && (session.state === SessionState.ReadingClueSelection) && (session.getCurrentClue() === clue)) {
                    readClueAloud();
                }
            }, ALL_WAGER_CLUE_DELAY_MS);
        });
    }
    else {
        readClueAloud();
    }
}

function displayTossupClue(sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    session.displayTossupClue();
    startTimeout(sessionName, SessionTimeoutType.BuzzWindow, () => finishBuzzWindow(sessionName));
    emitStateUpdate(sessionName);

    attemptAccelerateWindowOpen(sessionName);
}

// if there's only one clue remaining in the current round, save some time by "forcing" the current clue selector to select it automatically
export function attemptForceSelectFinalClue(sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return false;
    }

    // only force select a clue if it's the last one remaining in the current round
    const currentRound = session.getCurrentRound();
    if (!currentRound) {
        return false;
    }

    const finalCluePosition = currentRound.getFinalCluePosition();
    if (!finalCluePosition || !finalCluePosition.validate()) {
        return false;
    }

    const forceSelectFinalClue = () => {
        let session = getSession(sessionName);
        if (!session) {
            return;
        }

        // because this isn't a "real" clue selection, we may not have reset clue selection yet
        session.resetClueSelection();

        // whoever would have been prompted to select this clue still needs to be the one who gets it, in case it's a wager
        session.updateClueSelector();

        selectClue(sessionName, session.clueSelectorID, finalCluePosition.categoryIndex, finalCluePosition.clueIndex);
    }

    const finalClueBonus = currentRound.categories[finalCluePosition.categoryIndex].clues[finalCluePosition.clueIndex].bonus;

    // we don't want to force select a clue without giving the players some warning with an announcement
    // however: clue bonuses will always be announced, so we don't have to worry about it in that case
    if (finalClueBonus) {
        forceSelectFinalClue();
    }
    else {
        showAnnouncement(sessionName, SessionAnnouncement.FinalClue, forceSelectFinalClue);
    }

    return true;
}

function handleSelectClue(socket: Socket, sessionName: string, categoryIndex: number, clueIndex: number) {
    let session = getSession(sessionName);
    if (!session || (session.state !== SessionState.PromptClueSelection) || (session.currentAnnouncement !== undefined)) {
        return false;
    }

    if ((socket.id !== session.clueSelectorID) || (session.players[socket.id]?.state !== PlayerState.PromptClueSelection)) {
        return false;
    }

    if (!Number.isInteger(categoryIndex) || !Number.isInteger(clueIndex)) {
        return false;
    }

    const clue = session.getCurrentRound()?.categories[categoryIndex]?.clues[clueIndex];
    if (!clue || clue.completed) {
        return false;
    }

    // a clue that we select automatically doesn't do this. otherwise, players might not get a chance to reverse the decisions before it
    session.clearPlayerClueDecisions();

    selectClue(sessionName, socket.id, categoryIndex, clueIndex);
    return true;
}

export function selectClue(sessionName: string, selectorID: SocketID, categoryIndex: number, clueIndex: number) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    session.setPlayersIdle();
    session.selectClue(categoryIndex, clueIndex);
    preloadClueVoiceLine(sessionName);

    if (session.getCurrentClue()?.bonus !== TriviaClueBonus.AllWager) {
        playAudio(sessionName, AudioType.ClueSelected);
    }

    const handleSelectClueInternal = () => {
        let session = getSession(sessionName);
        if (!session) {
            return;
        }

        stopTimeout(sessionName, SessionTimeoutType.ReadingClueSelection);

        switch (session.getCurrentClue()?.bonus) {
            case TriviaClueBonus.Wager:
                {
                    // set the spotlight responder ID in advance, just in case their socket ID happens to change during the announcement
                    session.spotlightResponderID = selectorID;
                    session.wagerBonusCount++;

                    playAudio(sessionName, AudioType.Applause);
                    playAudio(sessionName, AudioType.FoundWagerBonus);

                    showAnnouncement(sessionName, SessionAnnouncement.ClueBonusWager, () => {
                        let session = getSession(sessionName);
                        if (!session) {
                            return;
                        }

                        promptResponse(sessionName, PlayerResponseType.Wager, session.spotlightResponderID);
                    }, WAGER_BONUS_VOICE_DELAY_MS);
                }
                break;
            case TriviaClueBonus.AllWager:
                {
                    showAnnouncement(sessionName, SessionAnnouncement.ClueBonusAllWager, () => {
                        let session = getSession(sessionName);
                        if (!session) {
                            return;
                        }

                        session.clearPlayerClueDecisions();

                        const solventPlayerIDs = session.getSolventPlayerIDs();

                        // nobody has any money to wager, so all that's left to do is show everyone the clue
                        if (!solventPlayerIDs.length) {
                            readClue(sessionName);
                            return;
                        }

                        playAudio(sessionName, AudioType.AllWagerCategoryRevealed);
                        playVoiceLine(sessionName, VoiceLineType.RevealAllWagerCategory, ALL_WAGER_VOICE_DELAY_MS);
                        promptResponse(sessionName, PlayerResponseType.Wager, ...solventPlayerIDs);
                    });
                }
                break;
            case TriviaClueBonus.AllPlay:
                {
                    session.currentResponderIDs = Object.keys(session.players);
                    showAnnouncement(sessionName, SessionAnnouncement.ClueBonusAllPlay, () => readClue(sessionName));
                }
                break;
            default:
                {
                    readClue(sessionName);
                }
                break;
        }

        emitStateUpdate(sessionName);
    }

    const clue = session.getCurrentClue();

    // the clue selector has the slight advantage of knowing the category and clue value before everyone else... so we read it out to make sure everyone's on the same page
    // bonus clues are an exception to this rule, but the category and clue value info will be presented somehow else in those cases
    if (clue && !clue.bonus) {
        io.in(sessionName).emit(ServerSocket.SelectClue, categoryIndex, clueIndex);

        session.readClueSelection();
        playVoiceLine(sessionName, VoiceLineType.ReadClueSelection, CLUE_SELECTION_VOICE_DELAY_MS);

        emitStateUpdate(sessionName);

        // hosts don't know what's behind a clue until it's selected. make sure they have it before it's time to display it
        emitCurrentClueUpdate(sessionName);

        startTimeout(sessionName, SessionTimeoutType.ReadingClueSelection, handleSelectClueInternal);
    }
    else {
        handleSelectClueInternal();
        emitCurrentClueUpdate(sessionName);

        io.in(sessionName).emit(ServerSocket.SelectClue, categoryIndex, clueIndex);
    }
}

function finishBuzzWindow(sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    stopTimeout(sessionName, SessionTimeoutType.BuzzWindow);

    // if the tossup window is active, it means that someone buzzed in. the buzz window didn't really end, so bail out
    if (session.timeoutInfo[SessionTimeoutType.TossupWindow]) {
        // restarting a timeout back to 0 is meant to immediatly trigger its callback
        restartTimeout(sessionName, SessionTimeoutType.TossupWindow, 0);
        return;
    }

    if (!session.getCurrentClue()?.isAllPlayClue()) {
        playAudio(sessionName, AudioType.BuzzWindowTimeout);
    }

    session.finishBuzzWindow();

    // we didn't actually get a response (because nobody buzzed in). we're just hooking into the decision reveal system so we can display the correct answer
    const showCorrectAnswer = true;
    io.to(Object.keys(session.hosts)).emit(HostServerSocket.RevealClueDecision, showCorrectAnswer);
    emitStateUpdate(sessionName);
    playVoiceLine(sessionName, VoiceLineType.ShowCorrectAnswer);

    startTimeout(sessionName, SessionTimeoutType.ReadingClueDecision, () => finishRevealClueDecision(sessionName, showCorrectAnswer));
}

function handleBuzz(socket: Socket, sessionName: string, windowID: number, tapTimeMs: number) {
    let session = getSession(sessionName);
    if (!session || (session.state !== SessionState.ClueTossup)) {
        return false;
    }

    // this buzz was meant for a previous clue
    if (windowID !== session.windowID) {
        return false;
    }

    // the buzzer isn't live on anyone's screen yet — ignore early buzzes from hacked or misbehaving clients
    if (Date.now() < (session.buzzWindowOpenTimeMs - Session.WINDOW_OPEN_TOLERANCE_MS)) {
        return false;
    }

    if (!session.buzz(socket.id, tapTimeMs)) {
        return false;
    }

    if (!session.timeoutInfo[SessionTimeoutType.TossupWindow]) {
        // this must be the first buzz attempt!
        playAudio(sessionName, AudioType.Buzz);
        startTimeout(sessionName, SessionTimeoutType.TossupWindow, () => finishTossupWindow(sessionName));
    }
    else if (!session.getPendingBuzzPlayerIDs().length) {
        // nobody else is left to buzz in, so there's nothing left to wait for
        restartTimeout(sessionName, SessionTimeoutType.TossupWindow, 0);
    }

    return true;
}

function finishTossupWindow(sessionName: string) {
    stopTimeout(sessionName, SessionTimeoutType.TossupWindow);

    let session = getSession(sessionName);
    if (!session || (session.state !== SessionState.ClueTossup)) {
        return;
    }

    const responderID = session.getFinalBuzzPlayerID();
    if (responderID) {
        stopTimeout(sessionName, SessionTimeoutType.BuzzWindow);
        promptResponse(sessionName, PlayerResponseType.Clue, responderID);
    }
}

function handleUpdateResponse(socket: Socket, sessionName: string, response: string, windowID: number) {
    let session = getSession(sessionName);
    if (!session || !session.canRespond(socket.id) || (typeof response !== "string")) {
        return;
    }

    // this response was meant for a previous window
    if (windowID !== session.windowID) {
        return;
    }

    session.updateResponse(socket.id, response.toLowerCase());
    emitPlayerResponsesUpdate(sessionName, socket.id);
}

// the final response is included with its submission, so it doesn't matter if any of the updates leading up to it went missing
function handleSubmitResponse(socket: Socket, sessionName: string, response: string, windowID: number) {
    let session = getSession(sessionName);
    if (!session || !session.canRespond(socket.id) || (typeof response !== "string")) {
        return false;
    }

    if (windowID !== session.windowID) {
        return false;
    }

    session.updateResponse(socket.id, response.toLowerCase());
    session.submitResponse(socket.id);
    emitStateUpdate(sessionName);

    const numSubmittedResponders = session.getNumSubmittedResponders();
    const numResponders = session.currentResponderIDs.length;

    if (!session.spotlightResponderID) {
        io.to(Object.keys(session.hosts)).emit(HostServerSocket.UpdateNumSubmittedResponders, numSubmittedResponders, numResponders);
    }

    // finish the response window early if we aren't waiting for any more submissions
    if (session.canFinishResponseWindow()) {
        runWithErrorHandling(() => finishResponseWindow(sessionName), undefined, sessionName);
    }

    return true;
}

async function finishResponseWindow(sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    stopTimeout(sessionName, SessionTimeoutType.ResponseWindow);

    // it's possible the response window ended early (because all of the players finished submitting responses, for example)
    io.in(sessionName).emit(ServerSocket.StopTimeout);

    session.resetPlayerSubmissions();

    const isAllWagerClue = session.getCurrentClue()?.bonus === TriviaClueBonus.AllWager;

    switch (session.state) {
        case SessionState.ClueResponse:
            {
                if (!isAllWagerClue) {
                    playAudio(sessionName, AudioType.ClueResponseSubmitted);
                }
                session.finishClueResponseWindow();
                emitStateUpdate(sessionName);

                // there's only one response window for an all play/wager, so we can safely announce the correct answer to begin with
                // before finding any of the decisions
                if (session.getCurrentClue()?.isAllPlayClue()) {
                    // request every responder's decision at once, in parallel with the correct answer announcement
                    const decisionsPromise = Promise.all(session.currentResponderIDs.map(responderID => session!.getClueDecision(responderID)))
                        .catch((e) => { emitServerError(e, undefined, sessionName); return undefined; });

                    const showCorrectAnswer = true;
                    io.to(Object.keys(session.hosts)).emit(HostServerSocket.RevealClueDecision, showCorrectAnswer);
                    playVoiceLine(sessionName, VoiceLineType.ShowCorrectAnswer, VOICE_DELAY_MS);

                    startTimeout(sessionName, SessionTimeoutType.ReadingClueDecision, () => batchRevealClueDecision(sessionName, decisionsPromise));
                }
                else {
                    await recursiveRevealClueDecision(sessionName, false, Date.now() + VOICE_DELAY_MS);
                }
            }
            break;
        case SessionState.WagerResponse:
            {
                if (!isAllWagerClue) {
                    playAudio(sessionName, AudioType.WagerResponseSubmitted);
                }
                readClue(sessionName);
                emitStateUpdate(sessionName);
            }
            break;
    }
}

async function batchRevealClueDecision(sessionName: string, decisionsPromise: Promise<TriviaClueDecision[] | undefined>) {
    stopTimeout(sessionName, SessionTimeoutType.ReadingClueDecision);

    io.in(sessionName).emit(ServerSocket.StopTimeout);

    const decisions = await decisionsPromise;
    if (!decisions) {
        return;
    }

    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    for (const responderID of session.currentResponderIDs) {
        const responder = session.players[responderID];
        const decisionInfo = responder?.clueDecisionInfo;

        if (responder && decisionInfo) {
            sendTelemetryEvent(TelemetryEvent.ClueDecision, sessionName, {
                player_answer: decisionInfo.response,
                clue: decisionInfo.clue.question,
                answer: decisionInfo.clue.answer,
                clue_value: decisionInfo.clueValue * ((decisionInfo.decision === TriviaClueDecision.Correct) ? 1 : -1)
            });
        }
    }

    session.displayingCorrectAnswer = true;
    session.state = SessionState.ReadingClueDecision;

    // this emits a state update, revealing every decision and score change at once
    startPositionChangeAnimation(sessionName);

    startTimeout(sessionName, SessionTimeoutType.ReadingClueDecision, () => finishRevealClueDecision(sessionName, true));
}

// make a series of recursive calls to get a clue decision for each responder
async function recursiveRevealClueDecision(sessionName: string, showCorrectAnswer: boolean = false, minRevealTimeMs: number = 0) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    stopTimeout(sessionName, SessionTimeoutType.ReadingClueDecision);

    // turn off the client timer while we wait for a decision. it's an async process, so we can't guarantee how long it will take
    io.in(sessionName).emit(ServerSocket.StopTimeout);

    const responderID = session.findUndecidedResponderID();

    debugLog(LogCategory.ClueDecision, `found undecided responder ID: ${responderID}`, LogVerbosity.VeryVerbose);

    if (!responderID) {
        debugLog(LogCategory.ClueDecision, `done revealing clue decisions`, LogVerbosity.VeryVerbose);

        if (session.currentResponderIDs.length || session.getCurrentClue()?.isAllPlayClue()) {
            finishRevealClueDecision(sessionName, showCorrectAnswer);
        }
        else {
            // if we had no responders somehow... still make sure we display the correct answer before moving on
            finishBuzzWindow(sessionName);
        }

        return;
    }

    let decision = TriviaClueDecision.Incorrect;

    try {
        decision = await session.getClueDecision(responderID, minRevealTimeMs);
    }
    catch (e) {
        emitServerError(e, undefined, sessionName);
        return;
    }

    const responder = session.players[responderID];
    const decisionInfo = responder?.clueDecisionInfo;

    // "needs more detail" isn't a final decision. this responder is about to respond again and will get a real decision then
    if (responder && decisionInfo && (decision !== TriviaClueDecision.NeedsMoreDetail)) {
        sendTelemetryEvent(TelemetryEvent.ClueDecision, sessionName, {
            player_answer: decisionInfo.response,
            clue: decisionInfo.clue.question,
            answer: decisionInfo.clue.answer,
            clue_value: decisionInfo.clueValue * ((decision === TriviaClueDecision.Correct) ? 1 : -1)
        });
    }

    // if the decision was "needs more detail" this responder is technically still eligible (in fact, they're about to be prompted to respond again)
    let noEligibleRespondersRemaining = (decision !== TriviaClueDecision.NeedsMoreDetail) && !session.getNumEligibleResponders();

    // decide if we should display the correct answer when we reveal this decision
    if (session.getCurrentClue()?.isAllPlayClue()) {
        showCorrectAnswer = true;
    }
    else {
        showCorrectAnswer = (decision === TriviaClueDecision.Correct) || noEligibleRespondersRemaining;
    }

    session.displayingCorrectAnswer = showCorrectAnswer;

    if (decision === TriviaClueDecision.Correct) {
        playAudio(sessionName, AudioType.CorrectDecision);
    }
    else if (decision === TriviaClueDecision.Incorrect) {
        //playAudio(sessionName, AudioType.IncorrectDecision);
    }

    // the hosts need to know whether they should be showing the correct answer before they show the decision. otherwise they might spoil it
    io.to(Object.keys(session.hosts)).emit(HostServerSocket.RevealClueDecision, showCorrectAnswer);

    startPositionChangeAnimation(sessionName);

    if (!session.getCurrentClue()?.isAllPlayClue() && noEligibleRespondersRemaining && decision === TriviaClueDecision.Incorrect) {
        playVoiceLine(sessionName, VoiceLineType.ShowCorrectAnswer);
    }
    else {
        playVoiceLine(sessionName, VoiceLineType.RevealClueDecision);

        if ((decision === TriviaClueDecision.Correct) && (session.getCurrentClue()?.bonus === TriviaClueBonus.Wager)) {
            playAudio(sessionName, AudioType.Applause);
        }
    }

    debugLog(LogCategory.ClueDecision, `revealing clue decision: ${decision}. display correct answer?: ${showCorrectAnswer}`, LogVerbosity.VeryVerbose);

    startTimeout(sessionName, SessionTimeoutType.ReadingClueDecision, () => recursiveRevealClueDecision(sessionName, showCorrectAnswer));
}

function finishRevealClueDecision(sessionName: string, showCorrectAnswer: boolean) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    stopTimeout(sessionName, SessionTimeoutType.ReadingClueDecision);

    // if we displayed the correct answer for any reason, we need to move on to a new clue
    if (showCorrectAnswer) {
        if (session.getCurrentRound()?.completed) {
            runWithErrorHandling(() => finishRound(sessionName), undefined, sessionName);
            return;
        }
        else {
            session.resetClueSelection();

            const didForceSelectFinalClue = attemptForceSelectFinalClue(sessionName);
            if (!didForceSelectFinalClue) {
                session.promptClueSelection();
                playVoiceLine(sessionName, VoiceLineType.PromptClueSelection);
            }
        }
    }
    else if (!session.getCurrentClue()?.isAllPlayClue()) {
        const spotlightResponder = session.players[session.spotlightResponderID];

        let clueDecision = TriviaClueDecision.Incorrect;
        if (spotlightResponder && spotlightResponder.clueDecisionInfo) {
            clueDecision = spotlightResponder.clueDecisionInfo.decision;
        }

        switch (clueDecision) {
            case TriviaClueDecision.Incorrect:
                {
                    // if we didn't display the correct answer, there's still at least 1 player who hasn't attempted a response yet
                    displayTossupClue(sessionName);
                }
                break;
            case TriviaClueDecision.NeedsMoreDetail:
                {
                    // re-initate the same responder, giving them an opportunity to provide more detail
                    promptResponse(sessionName, PlayerResponseType.Clue, session.spotlightResponderID);
                }
                break;
        }
    }
    else {
        throw new Error(`failed to finish revealing clue decision. all play?: ${session.getCurrentClue()?.isAllPlayClue()}, display correct answer?: ${showCorrectAnswer}`);
    }

    emitStateUpdate(sessionName);
}

export async function finishRound(sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    if (session.isFinalRound()) {
        playAudio(sessionName, AudioType.LongApplause);

        // the host announces which leaderboard spot the winner claimed, so we need to know that before the game is officially over
        await updateLeaderboard(sessionName);

        if (!getSession(sessionName)) {
            return;
        }
    }

    session.advanceRound();
    io.to(Object.keys(session.hosts)).emit(HostServerSocket.UpdateReadingCategoryIndex, -1);

    let announcement = session.isFinalRound() ? SessionAnnouncement.StartFinalRound : SessionAnnouncement.StartRound;

    if (session.state === SessionState.GameOver) {
        announcement = SessionAnnouncement.GameOver;

        debugLog(LogCategory.Session, `finished game #${session.gameCount} after ${session.getGameDurationSec()} seconds in session: ${sessionName}`, LogVerbosity.Normal);

        sendTelemetryEvent(TelemetryEvent.GameFinished, sessionName, {
            num_players: session.getConnectedPlayerIDs().length,
            game_duration_sec: session.getGameDurationSec(),
            session_duration_sec: session.getSessionDurationSec()
        });
    }
    else if (session.isFinalRound()) {
        const didForceSelectFinalClue = attemptForceSelectFinalClue(sessionName);
        if (didForceSelectFinalClue) {
            return;
        }
    }

    showAnnouncement(sessionName, announcement, () => {
        let session = getSession(sessionName);
        if (!session) {
            return;
        }

        emitTriviaRoundUpdate(sessionName);

        if (session.state === SessionState.GameOver) {
            return;
        }

        const didForceSelectFinalClue = attemptForceSelectFinalClue(sessionName);
        if (didForceSelectFinalClue) {
            return;
        }

        startReadingCategoryNames(sessionName);
        recursiveReadCategoryName(sessionName);
    });

    emitStateUpdate(sessionName);
}

function handleVoteToReverseDecision(socket: Socket, sessionName: string, responderID: SocketID) {
    let session = getSession(sessionName);
    if (!session) {
        return false;
    }

    const didReverseDecision = session.voteToReverseDecision(socket.id, responderID);
    if (didReverseDecision) {
        startPositionChangeAnimation(sessionName);
    }

    emitStateUpdate(sessionName);
    return true;
}

function handleResponseWindowArrived(socket: Socket, sessionName: string, timeoutType: SessionTimeoutType, windowID: number, slackMs: number) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    const player = session.players[socket.id];
    if (!player || !Number.isFinite(slackMs)) {
        return;
    }

    if (!session.receiveWindowAck(socket.id, windowID)) {
        return;
    }

    attemptAccelerateWindowOpen(sessionName);

    slackMs = Math.round(Math.min(Math.max(slackMs, -60000), 60000));

    debugLog(LogCategory.Timeout, `(${player.name}) received ${SessionTimeoutType[timeoutType]} with ${slackMs}ms of slack time remaining`, LogVerbosity.VeryVerbose);
}

const handlers: Record<PlayerSocket, Function> = {
    [PlayerSocket.Connect]: handleConnect,
    [PlayerSocket.LeaveSession]: handleLeaveSession,
    [PlayerSocket.UpdateSignature]: handleUpdateSignature,
    [PlayerSocket.UpdateSignatureStroke]: handleUpdateSignatureStroke,
    [PlayerSocket.GenerateGamePreview]: handleGenerateGamePreview,
    [PlayerSocket.StartGame]: handleStartGame,
    [PlayerSocket.SelectClue]: handleSelectClue,
    [PlayerSocket.Buzz]: handleBuzz,
    [PlayerSocket.UpdateResponse]: handleUpdateResponse,
    [PlayerSocket.SubmitResponse]: handleSubmitResponse,
    [PlayerSocket.VoteToReverseDecision]: handleVoteToReverseDecision,
    [PlayerSocket.ResponseWindowArrived]: handleResponseWindowArrived
}

export default function handlePlayerEvent(socket: Socket, event: PlayerSocket, ...args: any[]) {
    return runWithErrorHandling(() => {
        // handle any events that could occur before this player has joined a session
        // (these handlers won't take sessionName as their second param like all the other ones do)
        if (event === PlayerSocket.Connect) {
            return handlers[event](socket, ...args);
        }

        const sessionName = (socket as any).sessionName;
        getSession(sessionName)?.updatePlayerNetwork(socket.id);

        return handlers[event](socket, sessionName, ...args);
    }, socket);
}

const ACTIONS = [
    PlayerSocket.GenerateGamePreview, PlayerSocket.StartGame, PlayerSocket.UpdateSignature, PlayerSocket.SelectClue, PlayerSocket.Buzz,
    PlayerSocket.SubmitResponse, PlayerSocket.VoteToReverseDecision
];
const MAX_ACTION_RESULTS = 500;

export async function handlePlayerAction(socket: Socket, actionID: string, event: PlayerSocket, args: any[]) {
    const session = getSession((socket as any).sessionName);

    // this can happen if an action arrives before the client has finished reconnecting. they'll try again once they have
    if (!session || !session.players[socket.id]) {
        return ActionResult.NotInSession;
    }

    if (!ACTIONS.includes(event) || !Array.isArray(args) || (typeof actionID !== "string")) {
        return ActionResult.Rejected;
    }

    let accepted = session.actionResults.get(actionID);

    if (accepted === undefined) {
        accepted = Promise.resolve(handlePlayerEvent(socket, event, ...args)).then(result => !!result, () => false);

        if (session.actionResults.size >= MAX_ACTION_RESULTS) {
            session.actionResults.delete(session.actionResults.keys().next().value!);
        }

        session.actionResults.set(actionID, accepted);
    }

    return (await accepted) ? ActionResult.Accepted : ActionResult.Rejected;
}
