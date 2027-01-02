
import { CheatSocket, HostServerSocket, ServerSocket, SessionAnnouncement, SessionState, SessionTimeoutType, TriviaClueBonus, TriviaClueDecision, VoiceLineType } from "jparty-shared";
import { Socket } from "socket.io";

import { playVoiceLine } from "./audio.js";
import { attemptForceSelectFinalClue, finishRound, recursiveReadCategoryName, selectClue, startReadingCategoryNames } from "./handle-player-event.js";
import { Session } from "./session.js";
import { emitStateUpdate, emitTriviaRoundUpdate, getSession, restartTimeout, runWithErrorHandling, showAnnouncement, startPositionChangeAnimation } from "./session-utils.js";
import { io } from "../controller.js";
import { debugLog, LogCategory, LogVerbosity } from "../misc/log.js";

function handleAdjustMoney(socket: Socket, sessionName: string, amount: number, decision: TriviaClueDecision) {
    let session = getSession(sessionName);
    if (!session || !session.players[socket.id]) {
        return;
    }

    if (!Number.isInteger(amount) || (amount <= 0)) {
        return;
    }

    session.updatePlayerScore(socket.id, amount, decision);

    startPositionChangeAnimation(sessionName);
}

function isGameInProgress(session: Session) {
    return !!session.triviaGame && (session.state !== SessionState.Lobby) && (session.state !== SessionState.GameOver);
}

// drop whatever is currently happening, so that we can safely move on to something else
function interruptGame(session: Session) {
    session.stopAllTimeouts();
    io.in(session.name).emit(ServerSocket.StopTimeout);
    session.setCurrentAnnouncement(undefined);
    io.in(session.name).emit(HostServerSocket.HideAnnouncement, true);

    session.resetClueSelection();
    session.resetPlayerSubmissions();

    io.to(Object.keys(session.hosts)).emit(HostServerSocket.UpdateReadingCategoryIndex, -1);
}

function completeRoundExceptFirstCategory(session: Session, roundIndex: number) {
    const round = session.triviaGame?.rounds[roundIndex];
    if (!round) {
        return;
    }

    for (let categoryIndex = 1; categoryIndex < round.categories.length; categoryIndex++) {
        const category = round.categories[categoryIndex];

        for (let clueIndex = 0; clueIndex < category.clues.length; clueIndex++) {
            if (category.clues[clueIndex].bonus === TriviaClueBonus.Wager) {
                session.wagerBonusCount++;
            }

            round.setClueCompleted(categoryIndex, clueIndex);
        }
    }
}

function handleSkipToRound(socket: Socket, sessionName: string, targetRoundIndex: number, completeBoard: boolean = false) {
    let session = getSession(sessionName);
    if (!session || !session.triviaGame || !isGameInProgress(session)) {
        return;
    }

    // only skip forward
    if ((targetRoundIndex <= session.roundIndex) || (targetRoundIndex >= session.triviaGame.rounds.length)) {
        return;
    }

    interruptGame(session);

    session.roundIndex = targetRoundIndex;
    session.wagerBonusCount = (targetRoundIndex === 1) ? 1 : 3;

    if (completeBoard) {
        completeRoundExceptFirstCategory(session, targetRoundIndex);
    }

    emitStateUpdate(sessionName);

    const announcement = session.isFinalRound() ? SessionAnnouncement.StartFinalRound : SessionAnnouncement.StartRound;

    if (session.isFinalRound()) {
        emitTriviaRoundUpdate(sessionName);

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

        const didForceSelectFinalClue = attemptForceSelectFinalClue(sessionName);
        if (didForceSelectFinalClue) {
            return;
        }

        startReadingCategoryNames(sessionName);
        recursiveReadCategoryName(sessionName);
    });
}

function handleSkipToEndOfRound(socket: Socket, sessionName: string, targetRoundIndex: number) {
    let session = getSession(sessionName);
    if (!session || !session.triviaGame || !isGameInProgress(session)) {
        return;
    }

    if ((targetRoundIndex < session.roundIndex) || (targetRoundIndex >= session.triviaGame.rounds.length)) {
        return;
    }

    if (targetRoundIndex > session.roundIndex) {
        handleSkipToRound(socket, sessionName, targetRoundIndex, true /* completeBoard */);
        return;
    }

    interruptGame(session);

    completeRoundExceptFirstCategory(session, targetRoundIndex);
    emitTriviaRoundUpdate(sessionName);

    const didForceSelectFinalClue = attemptForceSelectFinalClue(sessionName);
    if (!didForceSelectFinalClue) {
        session.promptClueSelection();
        playVoiceLine(sessionName, VoiceLineType.PromptClueSelection);
    }

    emitStateUpdate(sessionName);
}

function handleSkipToGameOver(socket: Socket, sessionName: string) {
    let session = getSession(sessionName);
    if (!session || !session.triviaGame || !isGameInProgress(session)) {
        return;
    }

    interruptGame(session);

    // finishing the final round is what ends the game
    session.roundIndex = session.triviaGame.rounds.length - 1;
    return finishRound(sessionName);
}

// turn the first uncompleted clue in this round into a wager bonus, and immediately select it
function handleStartWagerClue(socket: Socket, sessionName: string) {
    let session = getSession(sessionName);
    if (!session || !isGameInProgress(session) || session.isFinalRound()) {
        return;
    }

    const categories = session.getCurrentRound()?.categories || [];
    const categoryIndex = categories.findIndex(category => category.clues.some(clue => !clue.completed));
    if (categoryIndex < 0) {
        return;
    }

    interruptGame(session);

    session.updateClueSelector();
    session.clearPlayerClueDecisions();

    if (!session.players[session.clueSelectorID]) {
        // nobody is here to wager anything
        session.promptClueSelection();
        emitStateUpdate(sessionName);
        return;
    }

    const clueIndex = categories[categoryIndex].clues.findIndex(clue => !clue.completed);
    categories[categoryIndex].clues[clueIndex].bonus = TriviaClueBonus.Wager;

    // the hosts might not have this round yet if it was only just announced
    emitTriviaRoundUpdate(sessionName);

    selectClue(sessionName, session.clueSelectorID, categoryIndex, clueIndex);
}

function handleSkipTimeout(socket: Socket, sessionName: string) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    if (session.timeoutInfo[SessionTimeoutType.TossupWindow]) {
        restartTimeout(sessionName, SessionTimeoutType.TossupWindow, 0);
        return;
    }

    for (const timeoutType in session.timeoutInfo) {
        restartTimeout(sessionName, parseInt(timeoutType), 0);
    }
}

const handlers: Record<CheatSocket, Function> = {
    [CheatSocket.AddMoney]: (socket: Socket, sessionName: string, amount: number) => handleAdjustMoney(socket, sessionName, amount, TriviaClueDecision.Correct),
    [CheatSocket.SubtractMoney]: (socket: Socket, sessionName: string, amount: number) => handleAdjustMoney(socket, sessionName, amount, TriviaClueDecision.Incorrect),
    [CheatSocket.SkipToEndOfRound1]: (socket: Socket, sessionName: string) => handleSkipToEndOfRound(socket, sessionName, 0),
    [CheatSocket.SkipToRound2]: (socket: Socket, sessionName: string) => handleSkipToRound(socket, sessionName, 1),
    [CheatSocket.SkipToEndOfRound2]: (socket: Socket, sessionName: string) => handleSkipToEndOfRound(socket, sessionName, 1),
    [CheatSocket.SkipToRound3]: (socket: Socket, sessionName: string) => handleSkipToRound(socket, sessionName, 2),
    [CheatSocket.SkipToGameOver]: handleSkipToGameOver,
    [CheatSocket.StartWagerClue]: handleStartWagerClue,
    [CheatSocket.SkipTimeout]: (socket: Socket, sessionName: string) => handleSkipTimeout(socket, sessionName)
}

export default function handleCheatEvent(socket: Socket, event: CheatSocket, ...args: any[]) {
    const sessionName = (socket as any).sessionName;
    const userName = getSession(sessionName)?.players[socket.id]?.name || "host";
    const argsLabel = args.length ? ` (${args.join(", ")})` : "";

    debugLog(LogCategory.Session, `${userName} used cheat: ${event}${argsLabel} in session: ${sessionName}`, LogVerbosity.Verbose);

    runWithErrorHandling(() => handlers[event](socket, sessionName, ...args), socket, sessionName);
}
