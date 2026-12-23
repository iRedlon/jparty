
import {
    AttemptReconnectResult, DEFAULT_VOICE_SPEED, getEnumSize, getRandomChoice, getSortedSessionPlayerIDs, getVoiceDurationMs, getWeightedRandomKey, Host, MAX_EARNED_REVERSAL_SCORE_FOR_LEADERBOARD,
    getPresetGameSettings, parseWager, Player, PlayerResponseType, PlayerState, SessionAnnouncement, SessionHosts, SessionPlayers, SessionState, SessionTimeoutType, SocketID,
    TriviaClue, TriviaClueBonus, TriviaClueDecision, TriviaClueDecisionInfo, TriviaGame, TriviaGameSettings, TriviaGameSettingsPreset, TriviaRound, VoiceType
} from "jparty-shared";

import { getClueDecision } from "../api-requests/clue-decision.js";
import { generateTriviaGame } from "../api-requests/generate-trivia-game.js";
import { debugLog, LogCategory, LogVerbosity } from "../misc/log.js";
import { formatClueResponse } from "../misc/text-utils.js";

// this is a wrapper for Node timeouts. we utilize it to keep track of timeouts that are in progress, start/stop/restart them in an abstract way, and delay them if needed
export class TimeoutInfo {
    type: SessionTimeoutType;
    id: string;
    timeout: NodeJS.Timeout;
    callback: Function;
    durationMs: number;
    endTimeMs: number;

    constructor(type: SessionTimeoutType, callback: Function, durationMs: number) {
        this.type = type;
        this.id = Math.random().toString(16).slice(2, 6);
        this.callback = callback;
        this.durationMs = durationMs;

        debugLog(LogCategory.Timeout, `(${this.getDisplayName()}) was constructed`, LogVerbosity.VeryVerbose);

        this.startTimeout();
    }

    getDisplayName() {
        return `${SessionTimeoutType[this.type]}-${this.id}`;
    }

    resetEndTimeMs() {
        this.endTimeMs = Date.now() + this.durationMs;
    }

    startTimeout() {
        debugLog(LogCategory.Timeout, `(${this.getDisplayName()}) has started`, LogVerbosity.VeryVerbose);
        debugLog(LogCategory.Timeout, `--------------------------------------`, LogVerbosity.VeryVerbose);

        this.timeout = setTimeout(() => this.callback(), this.durationMs);
        this.resetEndTimeMs();
    }
}

type SessionTimeoutInfo = Record<number, TimeoutInfo>;

// what we know about a player's connection. used to give slower players a fair amount of extra time
interface PlayerNetworkInfo {
    recentRttMs: number[];
    lastSeenTimeMs: number;
    disconnectTimeMs: number;
}

export class Session {
    // keep this in memory so we can clear out sessions that have been idle for too long
    lastUpdatedTimeMs: number;

    // telemetry bookkeeping
    creationTimeMs: number;
    gameStartTimeMs: number;
    gameCount: number;

    // this game can be spectated by any number of hosts simultaneously, but only the creator of the session has certain privileges
    creatorSocketID: SocketID;
    hosts: SessionHosts;

    name: string;
    state: SessionState;
    triviaGameSettingsPreset: TriviaGameSettingsPreset;

    triviaGameSettings: TriviaGameSettings;
    triviaGame: TriviaGame | undefined;

    // if a game is being generated right now, this is the one that we actually want. any others have been replaced by it
    pendingTriviaGame: Promise<TriviaGame> | undefined;
    gamePreviewFailed: boolean;
    players: SessionPlayers;
    timeoutInfo: SessionTimeoutInfo;

    // store transient data that needs to be restored for clients in the event that they disconnect and reconnect
    readingCategoryIndex: number;
    currentAnnouncement: SessionAnnouncement | undefined;
    buzzPlayerIDs: SocketID[];
    buzzTapTimesMs: Record<SocketID, number>;
    buzzWindowOpenTimeMs: number;
    responseWindowOpenTimeMs: number;
    displayingCorrectAnswer: boolean;
    voiceType: VoiceType;
    voiceSpeed: number;
    currentVoiceLine: string;
    currentVoiceLineFinished: boolean;
    plannedVoiceLines: Map<string, string>;

    // clue selection info
    gameStarterID: SocketID;
    previousClueSelectorClientID: SocketID;
    clueSelectorID: SocketID;
    roundIndex: number;
    categoryIndex: number;
    clueIndex: number;
    wagerBonusCount: number;

    // response info
    currentResponderIDs: SocketID[];
    previousResponderIDs: SocketID[];
    spotlightResponderID: SocketID;

    windowID: number;
    pendingWindowAckType: SessionTimeoutType | undefined;
    pendingWindowAckPlayerIDs: SocketID[];
    windowAckWaitStartTimeMs: number;
    maxWindowAckRttMs: number;

    // keyed by client ID so that they survive a reconnect
    playerNetworkInfo: Record<string, PlayerNetworkInfo>;
    actionResults: Map<string, Promise<boolean>>;

    // remember what we've already sent, so that we don't need to send it again
    sentStateUpdates: Map<string, string>;
    sentTriviaRound: TriviaRound | undefined;

    constructor(name: string, creatorSocketID: SocketID, creatorClientID: SocketID) {
        // client IDs are provided by the clients, so don't let one like "__proto__" resolve to an inherited property
        this.playerNetworkInfo = Object.create(null);
        this.actionResults = new Map();
        this.sentStateUpdates = new Map();

        // this is never reset, not even for a new game. otherwise something meant for a window in the last game could be mistaken for this one
        this.windowID = 0;
        this.creatorSocketID = creatorSocketID;
        this.connectHost(creatorSocketID, creatorClientID);
        this.name = name;
        this.creationTimeMs = Date.now();
        this.gameStartTimeMs = 0;
        this.gameCount = 0;
        this.resetGame();
        this.voiceType = VoiceType.ModernMasculine;
        this.voiceSpeed = DEFAULT_VOICE_SPEED;
    }

    resetGame() {
        this.lastUpdatedTimeMs = Date.now();
        this.state = SessionState.Lobby;
        this.triviaGameSettingsPreset = TriviaGameSettingsPreset.Normal;
        this.triviaGameSettings = getPresetGameSettings(TriviaGameSettingsPreset.Normal);
        this.triviaGame = undefined;
        this.pendingTriviaGame = undefined;
        this.sentTriviaRound = undefined;
        this.gamePreviewFailed = false;
        this.resetPlayers();
        this.timeoutInfo = {};
        this.readingCategoryIndex = 0;
        this.currentAnnouncement = undefined;
        this.buzzPlayerIDs = [];
        this.buzzTapTimesMs = {};
        this.buzzWindowOpenTimeMs = 0;
        this.responseWindowOpenTimeMs = 0;
        this.displayingCorrectAnswer = false;
        this.currentVoiceLine = "";
        this.currentVoiceLineFinished = true;
        this.plannedVoiceLines = new Map();

        this.gameStarterID = "";
        this.previousClueSelectorClientID = "";
        this.clueSelectorID = "";
        this.roundIndex = 0;
        this.categoryIndex = 0;
        this.clueIndex = 0;
        this.wagerBonusCount = 0;

        this.currentResponderIDs = [];
        this.previousResponderIDs = [];
        this.spotlightResponderID = "";

        this.pendingWindowAckType = undefined;
        this.pendingWindowAckPlayerIDs = [];
        this.windowAckWaitStartTimeMs = 0;
        this.maxWindowAckRttMs = 0;

        this.promptGameStarter();
    }

    resetPlayers() {
        if (!this.players) {
            this.players = {};
            return;
        }

        for (const playerID in this.players) {
            // this player left during the last game, so they shouldn't be part of the next one
            if (this.players[playerID].queuedForDeletion) {
                delete this.players[playerID];
                continue;
            }

            this.players[playerID].reset();
        }
    }

    // =================
    // host logistics
    // =================
    connectHost(hostID: SocketID, clientID: string) {
        if (!this.hosts) {
            this.hosts = {};
        }

        this.hosts[hostID] = new Host(clientID);
    }

    disconnectHost(hostID: SocketID) {
        let host = this.hosts[hostID];
        if (host) {
            host.connected = false;
        }
    }

    attemptReconnectHost(newHostID: SocketID, clientID: string) {
        let oldHostID = "";
        for (const hostID in this.hosts) {
            if (this.hosts[hostID].clientID === clientID) {
                oldHostID = hostID;
                break;
            }
        }

        if (oldHostID === newHostID) {
            return AttemptReconnectResult.AlreadyConnected;
        }

        const disconnectedHost = this.hosts[oldHostID];
        if (!disconnectedHost) {
            return AttemptReconnectResult.InvalidClientID;
        }

        const wasStillConnected = disconnectedHost.connected;

        this.hosts[newHostID] = disconnectedHost;
        delete this.hosts[oldHostID];
        this.hosts[newHostID].connected = true;
        this.updateHostSocketID(oldHostID, newHostID);

        return wasStillConnected ? AttemptReconnectResult.AlreadyConnected : AttemptReconnectResult.HostSuccess;
    }

    updateHostSocketID(oldHostID: SocketID, newHostID: SocketID) {
        this.creatorSocketID = (this.creatorSocketID === oldHostID) ? newHostID : this.creatorSocketID;
    }

    // =================
    // player logistics
    // =================
    promptGameStarter() {
        if (this.gameStarterID || (this.state !== SessionState.Lobby)) {
            return;
        }

        const connectedPlayerIDs = this.getConnectedPlayerIDs();
        if (connectedPlayerIDs.length) {
            this.gameStarterID = getRandomChoice(connectedPlayerIDs);
        }

        const gameStarter = this.players[this.gameStarterID];
        if (!gameStarter) {
            return;
        }

        gameStarter.state = PlayerState.PromptStartGame;
    }

    connectPlayer(playerID: SocketID, clientID: string, playerName: string) {
        this.players[playerID] = new Player(clientID, playerName);

        // this player missed the start of the clue but should still be allowed to buzz in if they are eligible to do so
        const isReadingTossupClue = (this.state === SessionState.ReadingClue) && (this.getCurrentClue()?.bonus === TriviaClueBonus.None);
        if (((this.state === SessionState.ClueTossup) || isReadingTossupClue) && !this.previousResponderIDs.includes(playerID)) {
            this.players[playerID].state = PlayerState.PromptBuzz;
        }

        this.promptGameStarter();
    }

    updatePlayerSignature(playerID: SocketID, imageBase64: string, canvasPath: any[]) {
        let player = this.players[playerID];
        if (!player) {
            return;
        }

        player.signatureImageBase64 = imageBase64;
        player.signatureCanvasPath = canvasPath;
        player.signatureVersion = Date.now();
    }

    disconnectPlayer(playerID: SocketID) {
        let player = this.players[playerID];

        // a player who leaves on purpose will disconnect afterwards too. they're already gone, so don't start waiting for them to come back
        if (player && player.connected) {
            player.connected = false;
            this.getPlayerNetworkInfo(playerID).disconnectTimeMs = Date.now();
        }
    }

    // if this player was holding up the game, pass that responsibility off to someone else. returns whether they gave up the clue selection
    releasePlayerDuties(playerID: SocketID) {
        let releasedClueSelection = false;

        // whether they left on purpose or have been gone for too long: stop holding their place
        this.getPlayerNetworkInfo(playerID).disconnectTimeMs = 0;

        // the session is waiting for a clue selection from this player so we need to pass that responsibility off to another player
        if (!this.currentAnnouncement && (this.state === SessionState.PromptClueSelection) && (playerID === this.clueSelectorID)) {
            this.clueSelectorID = "";
            this.resetClueSelection();
            this.promptClueSelection();
            releasedClueSelection = true;
        }

        if (playerID === this.gameStarterID) {
            // only one player at a time should ever see the start button
            this.players[playerID]?.setIdle();
            this.gameStarterID = "";
            this.promptGameStarter();
        }

        return releasedClueSelection;
    }

    getPlayerIDByClientID(clientID: string) {
        return Object.keys(this.players).find(playerID => this.players[playerID].clientID === clientID);
    }

    // the newest connection always wins. when a phone drops off the network, it's usually back on a new socket long before we notice that the old one is dead
    attemptReconnectPlayer(newPlayerID: SocketID, clientID: string) {
        const oldPlayerID = this.getPlayerIDByClientID(clientID);
        if (!oldPlayerID) {
            return AttemptReconnectResult.InvalidClientID;
        }

        if (oldPlayerID === newPlayerID) {
            this.players[newPlayerID].connected = true;
            return AttemptReconnectResult.AlreadyConnected;
        }

        this.players[newPlayerID] = this.players[oldPlayerID];
        delete this.players[oldPlayerID];
        this.players[newPlayerID].connected = true;
        this.updatePlayerSocketID(oldPlayerID, newPlayerID);

        return AttemptReconnectResult.PlayerSuccess;
    }

    updatePlayerSocketID(oldPlayerID: SocketID, newPlayerID: SocketID) {
        this.buzzPlayerIDs = this.buzzPlayerIDs.map(playerID => (playerID === oldPlayerID) ? newPlayerID : playerID);

        if (oldPlayerID in this.buzzTapTimesMs) {
            this.buzzTapTimesMs[newPlayerID] = this.buzzTapTimesMs[oldPlayerID];
            delete this.buzzTapTimesMs[oldPlayerID];
        }

        for (const player of Object.values(this.players)) {
            if (player.clueDecisionInfo) {
                player.clueDecisionInfo.reversalVoterIDs = player.clueDecisionInfo.reversalVoterIDs.map(voterID => (voterID === oldPlayerID) ? newPlayerID : voterID);
            }
        }

        this.gameStarterID = (this.gameStarterID === oldPlayerID) ? newPlayerID : this.gameStarterID;
        this.clueSelectorID = (this.clueSelectorID === oldPlayerID) ? newPlayerID : this.clueSelectorID;
        this.spotlightResponderID = (this.spotlightResponderID === oldPlayerID) ? newPlayerID : this.spotlightResponderID;

        this.currentResponderIDs = this.currentResponderIDs.map(playerID => (playerID === oldPlayerID) ? newPlayerID : playerID);
        this.previousResponderIDs = this.previousResponderIDs.map(playerID => (playerID === oldPlayerID) ? newPlayerID : playerID);
        this.pendingWindowAckPlayerIDs = this.pendingWindowAckPlayerIDs.map(playerID => (playerID === oldPlayerID) ? newPlayerID : playerID);
    }

    deletePlayer(playerID: SocketID) {
        let player = this.players[playerID];
        if (!player) {
            return;
        }

        // only delete a player if the session is in a stable state, as a precaution to avoid mutating data that's actively in-use
        if ((this.state === SessionState.Lobby) || (this.state === SessionState.PromptClueSelection) || (this.state === SessionState.GameOver)) {
            delete this.players[playerID];
            return;
        }

        // alternatively, queue them for deletion so their player object can be safely deleted once the game is back in a stable state
        player.queuedForDeletion = true;
    }

    getConnectedPlayerIDs() {
        return Object.keys(this.players).filter(playerID => this.players[playerID].connected);
    }

    // =================
    // player network quality
    // =================

    // assume a mediocre connection until we've measured the real thing
    static DEFAULT_PLAYER_RTT_MS = 150;
    static NUM_RECENT_RTT_SAMPLES = 5;

    // never make everyone else wait any longer than this on account of one player's lag
    static MAX_PLAYER_RTT_ALLOWANCE_MS = 750;

    // clients check in every few seconds. if we've missed a couple of those then this player's phone is probably locked, or off the network
    static PLAYER_UNRESPONSIVE_DURATION_MS = 8000;

    // brief disconnects are routine. don't act as if a player has actually left until they've been gone for this long
    static PLAYER_AWAY_DURATION_MS = 4000;

    getPlayerNetworkInfo(playerID: SocketID) {
        const clientID = this.players[playerID].clientID;

        if (!this.playerNetworkInfo[clientID]) {
            this.playerNetworkInfo[clientID] = { recentRttMs: [], lastSeenTimeMs: Date.now(), disconnectTimeMs: 0 };
        }

        return this.playerNetworkInfo[clientID];
    }

    updatePlayerNetwork(playerID: SocketID, rttMs?: number | null) {
        if (!this.players[playerID]) {
            return;
        }

        const networkInfo = this.getPlayerNetworkInfo(playerID);
        networkInfo.lastSeenTimeMs = Date.now();

        if ((typeof rttMs === "number") && Number.isFinite(rttMs) && (rttMs >= 0)) {
            networkInfo.recentRttMs.push(rttMs);
            networkInfo.recentRttMs = networkInfo.recentRttMs.slice(-Session.NUM_RECENT_RTT_SAMPLES);
        }
    }

    isPlayerResponsive(playerID: SocketID) {
        if (!this.players[playerID]?.connected) {
            return false;
        }

        return (Date.now() - this.getPlayerNetworkInfo(playerID).lastSeenTimeMs) < Session.PLAYER_UNRESPONSIVE_DURATION_MS;
    }

    isPlayerAway(playerID: SocketID) {
        const player = this.players[playerID];
        if (!player) {
            return true;
        }

        return !player.connected && ((Date.now() - this.getPlayerNetworkInfo(playerID).disconnectTimeMs) >= Session.PLAYER_AWAY_DURATION_MS);
    }

    // how long we should expect to wait for something these players have already done to reach us, even if their connection hiccups
    getMaxPlayerRttMs(playerIDs: SocketID[]) {
        const rttsMs = playerIDs.filter(playerID => this.isPlayerResponsive(playerID)).map(playerID => {
            const { recentRttMs } = this.getPlayerNetworkInfo(playerID);
            return recentRttMs.length ? Math.max(...recentRttMs) : Session.DEFAULT_PLAYER_RTT_MS;
        });

        return Math.min(Math.max(0, ...rttsMs), Session.MAX_PLAYER_RTT_ALLOWANCE_MS);
    }

    getSolventPlayerIDs(): SocketID[] {
        let solventPlayerIDs = [];

        for (const playerID in this.players) {
            const player = this.players[playerID];

            if ((player.score > 0) && !player.queuedForDeletion) {
                solventPlayerIDs.push(playerID);
            }
        }

        return solventPlayerIDs;
    }

    setPlayersIdle() {
        for (const playerID in this.players) {
            this.players[playerID].setIdle();
        }
    }

    resetPlayerSubmissions() {
        for (const playerID in this.players) {
            this.players[playerID].resetSubmission();
        }
    }

    clearPlayerResponses() {
        for (const playerID in this.players) {
            this.players[playerID].clearResponses();
        }
    }

    clearPlayerClueDecisions() {
        for (const playerID in this.players) {
            this.players[playerID].clearClueDecision();
        }
    }

    updatePlayerScore(playerID: SocketID, value: number, decision?: TriviaClueDecision, modifier: number = 1) {
        let player = this.players[playerID];
        if (!player) {
            return;
        }

        const prevSortedPlayerIDs = getSortedSessionPlayerIDs(this.players);

        const isCorrect = decision === TriviaClueDecision.Correct;
        const decisionModifier = isCorrect ? 1 : -1;
        player.score += (value * modifier * decisionModifier);

        if (this.triviaGameSettingsPreset === TriviaGameSettingsPreset.Normal) {
            if (isCorrect && player.clueDecisionInfo?.isReversal) {
                player.earnedReversalScore += value;
            }
        }
        else {
            // kind of a hack: this session will not count for the leaderboard. communicate this to the client for each player by setting their
            // earned reversal score to an amount that would disqualify them individually
            player.earnedReversalScore = MAX_EARNED_REVERSAL_SCORE_FOR_LEADERBOARD + 1;
        }

        this.updatePlayerPositionChanges(prevSortedPlayerIDs);

        // if this player happens to be wagering right now, their current wager limits and wager response should be udpated with their updated score
        this.updateWagerLimits(playerID);
        this.updateResponse(playerID, player.responses[PlayerResponseType.Wager] + "");
    }

    updatePlayerPositionChanges(prevSortedPlayerIDs: string[]) {
        const newSortedPlayerIDs = getSortedSessionPlayerIDs(this.players);

        for (const playerID of newSortedPlayerIDs) {
            let player = this.players[playerID];
            if (!player) {
                continue;
            }

            const prevPosition = prevSortedPlayerIDs.indexOf(playerID);
            const newPosition = newSortedPlayerIDs.indexOf(playerID);

            if (prevPosition >= 0) {
                player.positionChange = prevPosition - newPosition;
            }
            else {
                player.positionChange = 0;
            }
        }
    }

    updateWagerLimits(responderID: SocketID) {
        let responder = this.players[responderID];
        if (!responder) {
            return;
        }

        const minWager = 0;
        let maxWager = 0;

        switch (this.getCurrentClue()?.bonus) {
            case TriviaClueBonus.Wager:
                {
                    const maxClueValue = this.getCurrentRound()?.getMaxClueValue() || 0;
                    maxWager = Math.max(responder.score, maxClueValue);
                }
                break;
            case TriviaClueBonus.AllWager:
                {
                    maxWager = Math.max(0, responder.score);
                }
                break;
        }

        responder.minWager = minWager;
        responder.maxWager = maxWager;
    }

    // ==================
    // timeout/announcement logistics
    // ==================

    // we should never need to fall back on this but just in case...
    static DEFAULT_TIMEOUT_DURATION_MS = 3000;

    // announcements animate in and out of frame. never let one end before it's had real time on screen, even if its voice line finished quickly
    static MIN_ANNOUNCEMENT_DURATION_MS = 3000;

    static MIN_ANNOUNCEMENT_DURATION_MS_OVERRIDES: { [key in SessionAnnouncement]?: number } = {
        [SessionAnnouncement.ClueBonusAllWager]: 6000
    };

    // an all play reveal puts everyone's decisions on screen at once. this warrants extra reading time
    static ALL_PLAY_DECISION_READING_PAD_MS = 2000;

    static TOSSUP_WINDOW_DURATION_MS = 750;

    // the longest we'll hold a window closed for everyone while we wait for each player to confirm that it's on their screen
    static MAX_WINDOW_OPEN_DURATION_MS = 1500;

    // when there's just one responder, waiting for them doesn't take anything away from the other players. so we can afford to be more patient
    static MAX_SPOTLIGHT_WINDOW_OPEN_DURATION_MS = 3000;

    static RESPONSE_WINDOW_OPEN_DELAY_MS = 300;
    static RESPONSE_WINDOW_OPEN_SLACK_MS = 250;
    static RESPONSE_WINDOW_CLOSE_SLACK_MS = 500;

    // client clocks are only ever an estimate, so tolerate an action that seems to have happened slightly before its window opened
    static WINDOW_OPEN_TOLERANCE_MS = 150;

    // a buzz can't claim to have been tapped any longer ago than this
    static MAX_BUZZ_TRAVEL_DURATION_MS = 1500;

    getMaxWindowOpenDurationMs(timeoutType: SessionTimeoutType) {
        const isSpotlightResponse = (timeoutType === SessionTimeoutType.ResponseWindow) && !!this.spotlightResponderID;
        return isSpotlightResponse ? Session.MAX_SPOTLIGHT_WINDOW_OPEN_DURATION_MS : Session.MAX_WINDOW_OPEN_DURATION_MS;
    }

    // keep listening for a little while after a window closes on screen, so that last second actions have time to reach us
    getWindowCloseSlackMs() {
        return Math.max(Session.RESPONSE_WINDOW_CLOSE_SLACK_MS, this.getMaxPlayerRttMs(Object.keys(this.players)) + Session.WINDOW_OPEN_TOLERANCE_MS);
    }

    // players whose buzzes were tapped within this long of the first one are considered to be tied
    // an easier clue is more likely to be a tossup. to make the effect of the tossup delay less noticable, we use the full delay duration
    // for easier clues, while using shorter and shorter delays as the clues become more difficult
    getTossupTieDurationMs() {
        return Session.TOSSUP_WINDOW_DURATION_MS / (this.getCurrentClue()?.difficulty || 1);
    }

    getResponseWindowDurationMs() {
        if (!this.triviaGame) {
            return 0;
        }

        let durationMs = this.triviaGame.settings.responseDurationSec * 1000;

        if (this.getCurrentClue()?.bonus === TriviaClueBonus.AllWager) {
            durationMs *= 2;
        }

        return durationMs;
    }

    getMinAnnouncementDurationMs() {
        if (this.currentAnnouncement !== undefined) {
            const overrideDurationMs = Session.MIN_ANNOUNCEMENT_DURATION_MS_OVERRIDES[this.currentAnnouncement];
            if (overrideDurationMs !== undefined) {
                return overrideDurationMs;
            }
        }

        return Session.MIN_ANNOUNCEMENT_DURATION_MS;
    }

    getCurrentVoiceLineDurationMs() {
        return getVoiceDurationMs(this.currentVoiceLine) / this.voiceSpeed;
    }

    getTimeoutDurationMs(timeoutType: SessionTimeoutType) {
        let durationMs = 0;

        if (!this.triviaGame) {
            return durationMs;
        }

        switch (timeoutType) {
            case SessionTimeoutType.ReadingCategoryName:
            case SessionTimeoutType.ReadingClueSelection:
                {
                    durationMs = this.getCurrentVoiceLineDurationMs();
                }
                break;
            case SessionTimeoutType.Announcement:
                {
                    durationMs = Math.max(this.getCurrentVoiceLineDurationMs(), this.getMinAnnouncementDurationMs());
                }
                break;
            case SessionTimeoutType.ReadingClue:
                {
                    // this is either the clue question itself, or the short intro line that precedes an all wager clue
                    if (this.currentVoiceLine) {
                        durationMs = this.getCurrentVoiceLineDurationMs();
                    }
                }
                break;
            case SessionTimeoutType.BuzzWindow:
                {
                    durationMs = this.getMaxWindowOpenDurationMs(timeoutType) + (this.triviaGame.settings.buzzWindowDurationSec * 1000) + this.getWindowCloseSlackMs();
                }
                break;
            case SessionTimeoutType.TossupWindow:
                {
                    // we're waiting for any buzz that was tapped in time to tie the first one, including the time it takes to get here from
                    // the laggiest player who might still be about to do so
                    const pendingPlayerIDs = this.getPendingBuzzPlayerIDs();
                    durationMs = 1;

                    if (pendingPlayerIDs.length) {
                        const firstTapTimeMs = Math.min(...Object.values(this.buzzTapTimesMs));
                        const lastArrivalTimeMs = firstTapTimeMs + this.getTossupTieDurationMs() + this.getMaxPlayerRttMs(pendingPlayerIDs);
                        durationMs = Math.max(lastArrivalTimeMs - Date.now(), durationMs);
                    }
                }
                break;
            case SessionTimeoutType.ResponseWindow:
                {
                    durationMs = this.getMaxWindowOpenDurationMs(timeoutType) + this.getResponseWindowDurationMs() + this.getWindowCloseSlackMs();
                }
                break;
            case SessionTimeoutType.ReadingClueDecision:
                {
                    durationMs = this.getRevealClueDecisionDurationMs();

                    if (!this.currentVoiceLineFinished) {
                        durationMs = Math.max(durationMs, this.getCurrentVoiceLineDurationMs());
                    }
                }
                break;
        }

        if (!durationMs) {
            durationMs = Session.DEFAULT_TIMEOUT_DURATION_MS;
        }

        return durationMs;
    }

    getRevealClueDecisionDurationMs() {
        if (!this.triviaGame) {
            return Session.DEFAULT_TIMEOUT_DURATION_MS;
        }

        return this.triviaGame.settings.revealDecisionDurationSec * 1000;
    }

    getTimeoutElapsedMs(timeoutType: SessionTimeoutType) {
        const timeoutInfo = this.timeoutInfo[timeoutType];
        if (!timeoutInfo) {
            return 0;
        }

        return Math.max(Date.now() - (timeoutInfo.endTimeMs - timeoutInfo.durationMs), 0);
    }

    getTimeoutDisplayWindowMs(timeoutType: SessionTimeoutType) {
        const timeoutInfo = this.timeoutInfo[timeoutType];
        if (!timeoutInfo) {
            return;
        }

        if ((timeoutType === SessionTimeoutType.BuzzWindow) && this.triviaGame) {
            return { openTimeMs: this.buzzWindowOpenTimeMs, closeTimeMs: this.buzzWindowOpenTimeMs + (this.triviaGame.settings.buzzWindowDurationSec * 1000) };
        }

        if ((timeoutType === SessionTimeoutType.ResponseWindow) && this.triviaGame) {
            return { openTimeMs: this.responseWindowOpenTimeMs, closeTimeMs: this.responseWindowOpenTimeMs + this.getResponseWindowDurationMs() };
        }

        return { openTimeMs: Date.now(), closeTimeMs: timeoutInfo.endTimeMs };
    }

    beginWindowAckWait(timeoutType: SessionTimeoutType, playerIDs: SocketID[]) {
        this.windowID++;
        this.pendingWindowAckType = timeoutType;
        this.pendingWindowAckPlayerIDs = playerIDs;
        this.windowAckWaitStartTimeMs = Date.now();
        this.maxWindowAckRttMs = 0;
    }

    // returns true if we were still waiting on this player to confirm the current window
    receiveWindowAck(playerID: SocketID, windowID: number) {
        if ((windowID !== this.windowID) || (this.pendingWindowAckType === undefined)) {
            return false;
        }

        if (!this.pendingWindowAckPlayerIDs.includes(playerID)) {
            return false;
        }

        this.pendingWindowAckPlayerIDs = this.pendingWindowAckPlayerIDs.filter(pendingPlayerID => pendingPlayerID !== playerID);
        this.maxWindowAckRttMs = Math.max(this.maxWindowAckRttMs, Date.now() - this.windowAckWaitStartTimeMs);
        return true;
    }

    // always delay a response window opening by at least RESPONSE_WINDOW_OPEN_DELAY_MS unless we need to wait longer for a slow client
    getWindowOpenPadMs(timeoutType: SessionTimeoutType) {
        // nobody needs to be kept in sync with a lone responder. their time starts as soon as we know they can see what they're responding to
        if ((timeoutType === SessionTimeoutType.ResponseWindow) && this.spotlightResponderID) {
            return 0;
        }

        return Math.max(Session.RESPONSE_WINDOW_OPEN_DELAY_MS, (this.maxWindowAckRttMs / 2) + Session.RESPONSE_WINDOW_OPEN_SLACK_MS);
    }

    isWindowAckWaitFinished() {
        return (this.pendingWindowAckType !== undefined) && !this.pendingWindowAckPlayerIDs.some(playerID => this.isPlayerResponsive(playerID));
    }

    finishWindowAckWait() {
        const timeoutType = this.pendingWindowAckType;

        this.pendingWindowAckType = undefined;
        this.pendingWindowAckPlayerIDs = [];

        return timeoutType;
    }

    startTimeout(timeoutType: SessionTimeoutType, callback: Function) {
        debugLog(LogCategory.Timeout, `start timeout: ${SessionTimeoutType[timeoutType]}`, LogVerbosity.VeryVerbose);
        this.stopTimeout(timeoutType);
        this.timeoutInfo[timeoutType] = new TimeoutInfo(timeoutType, callback, this.getTimeoutDurationMs(timeoutType));
    }

    stopTimeout(timeoutType: SessionTimeoutType) {
        let timeoutInfo = this.timeoutInfo[timeoutType];
        if (timeoutInfo) {
            debugLog(LogCategory.Timeout, `stop timeout: ${SessionTimeoutType[timeoutType]}`, LogVerbosity.VeryVerbose);
            clearTimeout(timeoutInfo.timeout);
            delete this.timeoutInfo[timeoutType];
        }
    }

    stopAllTimeouts() {
        for (let timeoutType = 0; timeoutType < getEnumSize(SessionTimeoutType); timeoutType++) {
            this.stopTimeout(timeoutType);
        }
    }

    restartTimeout(timeoutType: SessionTimeoutType, newDurationMs: number) {
        let timeoutInfo = this.timeoutInfo[timeoutType];
        if (timeoutInfo) {
            const oldTimeoutID = timeoutInfo.id;

            this.stopTimeout(timeoutType);
            this.timeoutInfo[timeoutType] = new TimeoutInfo(timeoutType, timeoutInfo.callback, newDurationMs);

            const newTimeoutID = this.timeoutInfo[timeoutType].id;

            debugLog(LogCategory.Timeout, `restart timeout: ${SessionTimeoutType[timeoutType]} was (${oldTimeoutID}) but is now (${newTimeoutID})`, LogVerbosity.VeryVerbose);
        }
    }

    setCurrentAnnouncement(announcement: SessionAnnouncement | undefined) {
        this.currentAnnouncement = announcement;
    }

    setCurrentVoiceLine(voiceLine: string) {
        this.currentVoiceLine = voiceLine;
        this.currentVoiceLineFinished = false;
    }

    // ======================
    // trivia game logistics
    // ======================
    setGameSettings(gameSettings: TriviaGameSettings) {
        this.triviaGameSettings = TriviaGameSettings.clone(gameSettings);
    }

    setClueYearRange(minClueYear: number, maxClueYear: number) {
        this.triviaGameSettings.minClueYear = minClueYear;
        this.triviaGameSettings.maxClueYear = maxClueYear;
    }

    // returns false if this game isn't needed anymore, because we asked for another one or started playing before it was ready
    async generateTriviaGame(gameSettings: TriviaGameSettings) {
        const pendingTriviaGame = generateTriviaGame(TriviaGameSettings.clone(gameSettings));
        this.pendingTriviaGame = pendingTriviaGame;

        const isStillNeeded = () => (this.pendingTriviaGame === pendingTriviaGame) && (this.state === SessionState.Lobby);

        try {
            const triviaGame = await pendingTriviaGame;
            if (!isStillNeeded()) {
                return false;
            }

            this.triviaGame = triviaGame;
            return true;
        }
        catch (e) {
            if (!isStillNeeded()) {
                return false;
            }

            throw e;
        }
        finally {
            if (this.pendingTriviaGame === pendingTriviaGame) {
                this.pendingTriviaGame = undefined;
            }
        }
    }

    // make sure that we have a game to play. if one is already on its way (i.e. the preview) then wait for it instead of starting over
    async prepareTriviaGame() {
        while (!this.triviaGame && (this.state === SessionState.Lobby)) {
            if (this.pendingTriviaGame) {
                await this.pendingTriviaGame.catch(() => {});
            }
            else {
                await this.generateTriviaGame(this.triviaGameSettings);
            }
        }
    }

    getCurrentRound() {
        if (this.triviaGame) {
            return this.triviaGame.rounds[this.roundIndex];
        }
    }

    getReadingCategory() {
        const currentRound = this.getCurrentRound();
        if (currentRound && this.readingCategoryIndex >= 0 && this.readingCategoryIndex < currentRound.settings.numCategories) {
            return currentRound.categories[this.readingCategoryIndex];
        }
    }

    getCurrentCategory() {
        const currentRound = this.getCurrentRound();
        if (currentRound) {
            return currentRound.categories[this.categoryIndex];
        }
    }

    getCurrentClue() {
        const currentCategory = this.getCurrentCategory();
        if (currentCategory) {
            return currentCategory.clues[this.clueIndex];
        }
    }

    // the value of a clue depends on the responder, and possibly on the decision to their response
    getClueValue(clue: TriviaClue | undefined, responderID: SocketID, decision: TriviaClueDecision) {
        if (!clue) {
            return 0;
        }

        let responder = this.players[responderID];
        if (!responder) {
            return clue.value;
        }

        switch (clue.bonus) {
            case TriviaClueBonus.Wager:
            case TriviaClueBonus.AllWager:
                {
                    return responder.responses[TriviaClueBonus.Wager];
                }
            case TriviaClueBonus.AllPlay:
                {
                    // "all plays" are intended to be casual, don't penalize incorrect answers
                    if (decision === TriviaClueDecision.Incorrect) {
                        return 0;
                    }
                    else {
                        return clue.value;
                    }
                }
            default:
                {
                    return clue.value;
                }
        }
    }

    isFinalRound() {
        if (!this.triviaGame) {
            return false;
        }

        return this.roundIndex === (this.triviaGame.rounds.length - 1);
    }

    advanceRound() {
        if (!this.triviaGame) {
            return;
        }

        this.setPlayersIdle();

        if (this.isFinalRound()) {
            this.endGame();
        }
        else {
            this.roundIndex++;
        }
    }

    forcePromptClueSelection() {
        this.stopAllTimeouts();
        this.resetClueSelection();
        this.promptClueSelection();
    }

    getCurrentLeader() {
        const sortedPlayerIDs = getSortedSessionPlayerIDs(this.players);
        if (sortedPlayerIDs.length > 0) {
            return this.players[sortedPlayerIDs[0]];
        }
    }

    // if there's a tie (i.e. at the start of the game, when everyone has $0) choose one of them randomly
    getLowestScorePlayerID() {
        const presentPlayerIDs = Object.keys(this.players).filter(playerID => !this.players[playerID].queuedForDeletion && !this.isPlayerAway(playerID));
        if (!presentPlayerIDs.length) {
            return "";
        }

        const lowestScore = Math.min(...presentPlayerIDs.map(playerID => this.players[playerID].score));
        return getRandomChoice(presentPlayerIDs.filter(playerID => this.players[playerID].score === lowestScore));
    }

    getSessionDurationSec() {
        return Math.round((Date.now() - this.creationTimeMs) / 1000);
    }

    getGameDurationSec() {
        return Math.round((Date.now() - this.gameStartTimeMs) / 1000);
    }

    endGame() {
        this.state = SessionState.GameOver;
        this.setPlayersIdle();
        this.stopAllTimeouts();
    }

    readCategoryNames() {
        this.state = SessionState.ReadingCategoryNames;

        // we haven't gotten to the first category yet, it needs to be introduced first
        this.readingCategoryIndex = -1;
        this.setPlayersIdle();
    }

    isFirstClueSelection() {
        const currentRound = this.getCurrentRound();
        if (!currentRound) {
            return false;
        }

        return !currentRound.categories.some(category => category.clues.some(clue => clue.completed));
    }

    hasNewClueSelector() {
        const clueSelector = this.players[this.clueSelectorID];
        if (!clueSelector) {
            return false;
        }

        return this.previousClueSelectorClientID !== clueSelector.clientID;
    }

    // clue selection is a stable state, so we want to make sure any unexpected behavior during the game resolves back here
    // and that all relevant session data is reset back to a clean slate for the next clue
    resetClueSelection() {
        this.setPlayersIdle();
        this.clearPlayerResponses();
        this.spotlightResponderID = "";
        this.readingCategoryIndex = 0;
        this.displayingCorrectAnswer = false;

        for (const playerID in this.players) {
            // we're done with the previous clue, so nothing needs this player's data anymore. delete them directly because our state might not have changed yet
            if (this.players[playerID].queuedForDeletion) {
                delete this.players[playerID];
            }
        }

        this.currentResponderIDs = [];
        this.previousResponderIDs = [];
    }

    // decide who gets to select the next clue, based on how the previous one went
    updateClueSelector(promptLowestScorePlayer: boolean = false) {
        const connectedPlayerIDs = this.getConnectedPlayerIDs();

        // a player who earned this selection shouldn't lose it just because their connection dropped for a moment. if they don't make it back in time,
        // the selection will be passed on to someone else
        const previousCorrectResponderIDs = Object.keys(this.players).filter((playerID: SocketID) => {
            const player = this.players[playerID];
            if (!player || this.isPlayerAway(playerID) || !player.clueDecisionInfo) {
                return false;
            }

            if (player.clueDecisionInfo.clue.id === this.getCurrentClue()?.id) {
                return player.clueDecisionInfo.decision === TriviaClueDecision.Correct;
            }

            return false;
        });

        this.previousClueSelectorClientID = this.players[this.clueSelectorID] ? `${this.players[this.clueSelectorID].clientID}` : "";

        // a new round is starting, we need to set the clue selector to be the player with the lowest value
        if (promptLowestScorePlayer) {
            this.clueSelectorID = this.getLowestScorePlayerID();
        }
        // otherwise: give clue selector privileges to a connected player who responded correctly to the previous clue
        // in most cases, there will be exactly one previous correct responder but if there are multiple, choose one of them randomly
        else if (previousCorrectResponderIDs.length > 0) {
            this.clueSelectorID = getRandomChoice(previousCorrectResponderIDs);
        }

        // default to our previous clue selector, but make sure they're still around
        if (!this.clueSelectorID || this.isPlayerAway(this.clueSelectorID)) {
            // we have no valid clue selectors. just pick a new one at random
            if (connectedPlayerIDs.length > 0) {
                this.clueSelectorID = getRandomChoice(connectedPlayerIDs);
            }
        }
    }

    promptClueSelection(promptLowestScorePlayer: boolean = false) {
        this.state = SessionState.PromptClueSelection;
        this.updateClueSelector(promptLowestScorePlayer);

        // after all this, make sure we actually have a clue selector. if we don't: that probably means there are no connected players right now
        if (this.clueSelectorID && this.players[this.clueSelectorID]) {
            this.players[this.clueSelectorID].state = PlayerState.PromptClueSelection;
        }
    }

    selectClue(categoryIndex: number, clueIndex: number) {
        this.clearPlayerClueDecisions();

        this.categoryIndex = categoryIndex;
        this.clueIndex = clueIndex;

        let currentRound = this.getCurrentRound();
        if (!currentRound) {
            return;
        }

        currentRound.setClueCompleted(categoryIndex, clueIndex);
    }

    readClueSelection() {
        this.state = SessionState.ReadingClueSelection;
        this.spotlightResponderID = "";
        this.setPlayersIdle();
    }

    readClue() {
        this.state = SessionState.ReadingClue;
        this.setPlayersIdle();

        // get the (locked) buzzer onto everyone's screen while the clue is still being read. then all that's left to do is unlock it at the right moment
        if (this.getCurrentClue()?.bonus === TriviaClueBonus.None) {
            for (const playerID in this.players) {
                this.players[playerID].state = PlayerState.PromptBuzz;
            }
        }
    }

    displayTossupClue() {
        this.state = SessionState.ClueTossup;
        this.buzzPlayerIDs = [];
        this.buzzTapTimesMs = {};
        this.spotlightResponderID = "";
        this.buzzWindowOpenTimeMs = Date.now() + this.getMaxWindowOpenDurationMs(SessionTimeoutType.BuzzWindow);

        let potentialResponderIDs: SocketID[] = [];

        for (const playerID in this.players) {
            // players may only respond to each clue once
            if (this.previousResponderIDs.includes(playerID)) {
                this.players[playerID].state = PlayerState.Idle;
                continue;
            }

            this.players[playerID].state = PlayerState.PromptBuzz;

            if (this.isPlayerResponsive(playerID)) {
                potentialResponderIDs.push(playerID);
            }
        }

        this.beginWindowAckWait(SessionTimeoutType.BuzzWindow, potentialResponderIDs);
    }

    // players who could still buzz in for the current clue
    getPendingBuzzPlayerIDs() {
        return Object.keys(this.players).filter(playerID => {
            return (this.players[playerID].state === PlayerState.PromptBuzz) && !this.buzzPlayerIDs.includes(playerID) && this.isPlayerResponsive(playerID);
        });
    }

    // buzzes are judged by when they were tapped instead of when we heard about them, so that a slow connection isn't a disadvantage
    // returns true if the buzz counted
    buzz(playerID: SocketID, tapTimeMs?: number) {
        const player = this.players[playerID];
        if (!player || (player.state !== PlayerState.PromptBuzz)) {
            return false;
        }

        if (this.buzzPlayerIDs.includes(playerID)) {
            return true;
        }

        const nowMs = Date.now();

        if ((typeof tapTimeMs !== "number") || !Number.isFinite(tapTimeMs)) {
            tapTimeMs = nowMs;
        }

        // the tap time is a claim made by a client that we can't trust, so only believe it within reason
        const minTapTimeMs = Math.max(this.buzzWindowOpenTimeMs, nowMs - Session.MAX_BUZZ_TRAVEL_DURATION_MS);
        tapTimeMs = Math.max(Math.min(tapTimeMs, nowMs), minTapTimeMs);

        this.buzzPlayerIDs.push(playerID);
        this.buzzTapTimesMs[playerID] = tapTimeMs;

        debugLog(LogCategory.Buzz, `${player.name} buzzed in ${tapTimeMs - this.buzzWindowOpenTimeMs}ms after the window opened! it took ${nowMs - tapTimeMs}ms to get here`, LogVerbosity.Verbose);

        return true;
    }

    getFinalBuzzPlayerID() {
        const buzzPlayerIDs = this.buzzPlayerIDs.filter(playerID => this.players[playerID]);
        if (!buzzPlayerIDs.length) {
            return;
        }

        const firstTapTimeMs = Math.min(...buzzPlayerIDs.map(playerID => this.buzzTapTimesMs[playerID]));
        const tiedPlayerIDs = buzzPlayerIDs.filter(playerID => this.buzzTapTimesMs[playerID] <= (firstTapTimeMs + this.getTossupTieDurationMs()));

        // prefer players who are still connected, but it's better to wait for a disconnected player to come back than to ignore every buzz
        const connectedPlayerIDs = tiedPlayerIDs.filter(playerID => this.players[playerID].connected);
        const candidatePlayerIDs = connectedPlayerIDs.length ? connectedPlayerIDs : tiedPlayerIDs;

        let buzzPlayerTossupWeights: any = {};
        for (const buzzPlayerID of candidatePlayerIDs) {
            buzzPlayerTossupWeights[buzzPlayerID] = this.players[buzzPlayerID].tossupWeight;
        }

        const finalBuzzPlayerID = getWeightedRandomKey(buzzPlayerTossupWeights);
        const finalBuzzPlayer = this.players[finalBuzzPlayerID];

        debugLog(LogCategory.Buzz, `${finalBuzzPlayer.name} was chosen to respond!`, LogVerbosity.Verbose);

        // this wasn't a tossup if only one player attempted to buzz in
        if (candidatePlayerIDs.length > 1) {
            for (const buzzPlayerID of candidatePlayerIDs) {
                const buzzPlayer = this.players[buzzPlayerID];

                // the chosen player will be half as likely to win the next tossup they're part of
                // all of the non-chosen players are twice as likely to win the next tossup they're each a part of

                const weightModifier = (buzzPlayerID === finalBuzzPlayerID) ? 0.5 : 2;
                buzzPlayer.tossupWeight *= weightModifier;

                debugLog(LogCategory.Buzz, `${buzzPlayer.name} now has a tossup weight of: ${buzzPlayer.tossupWeight}`, LogVerbosity.VeryVerbose);
            }
        }

        return finalBuzzPlayerID;
    }

    // ==========================
    // player response logistics
    // ==========================
    finishBuzzWindow() {
        this.state = SessionState.ReadingClueDecision;
        this.setPlayersIdle();
        this.spotlightResponderID = "";
    }

    finishClueResponseWindow() {
        this.state = SessionState.WaitingForClueDecision;
        this.setPlayersIdle();

        if (this.getCurrentClue()?.isAllPlayClue()) {
            this.spotlightResponderID = "";
        }
    }

    // player response is a generic system. it can prompt any number of players for any of the different response types (i.e. clue, wager)
    // note that we pass in all responders who need to be prompted in one function call instead of individually for each responder
    promptResponse(responseType: PlayerResponseType, ...responderIDs: SocketID[]) {
        switch (responseType) {
            case PlayerResponseType.Clue:
                {
                    this.state = SessionState.ClueResponse;
                }
                break;
            case PlayerResponseType.Wager:
                {
                    this.state = SessionState.WagerResponse;
                }
                break;
        }

        this.setPlayersIdle();
        this.currentResponderIDs = [];

        for (let responderID of responderIDs) {
            let responder = this.players[responderID];
            if (!responder) {
                continue;
            }

            switch (responseType) {
                case PlayerResponseType.Clue:
                    {
                        responder.state = PlayerState.PromptClueResponse;
                    }
                    break;
                case PlayerResponseType.Wager:
                    {
                        responder.state = PlayerState.PromptWager;
                        this.updateWagerLimits(responderID);
                    }
                    break;
            }

            if (!this.currentResponderIDs.includes(responderID)) {
                this.currentResponderIDs.push(responderID);
            }

            if (!this.previousResponderIDs.includes(responderID)) {
                this.previousResponderIDs.push(responderID);
            }
        }

        if (!this.getCurrentClue()?.isAllPlayClue() && (responderIDs.length === 1)) {
            this.spotlightResponderID = responderIDs[0];
        }
        else {
            this.spotlightResponderID = "";
        }

        this.responseWindowOpenTimeMs = Date.now() + this.getMaxWindowOpenDurationMs(SessionTimeoutType.ResponseWindow);
        this.beginWindowAckWait(SessionTimeoutType.ResponseWindow, this.currentResponderIDs.filter(responderID => this.isPlayerResponsive(responderID)));
    }

    canRespond(responderID: SocketID) {
        const responder = this.players[responderID];
        if (!responder || ((responder.state !== PlayerState.PromptClueResponse) && (responder.state !== PlayerState.PromptWager))) {
            return false;
        }

        if ((this.state !== SessionState.ClueResponse) && (this.state !== SessionState.WagerResponse)) {
            return false;
        }

        // when multiple players are responding, the window isn't live on anyone's screen until it opens
        // a lone responder may start as soon as they're ready to
        return !!this.spotlightResponderID || (Date.now() >= (this.responseWindowOpenTimeMs - Session.WINDOW_OPEN_TOLERANCE_MS));
    }

    updateResponse(responderID: SocketID, response: string) {
        let responder = this.players[responderID];
        if (!responder) {
            return;
        }

        switch (responder.state) {
            case PlayerState.PromptClueResponse:
                {
                    responder.responses[PlayerResponseType.Clue] = formatClueResponse(response);
                }
                break;
            case PlayerState.PromptWager:
                {
                    let wager = parseWager(response);

                    if (isNaN(wager)) {
                        wager = 0;
                    }

                    // clamp the responder's wager between their wager limits
                    wager = Math.min(Math.max(wager, responder.minWager), responder.maxWager);
                    responder.responses[PlayerResponseType.Wager] = wager;
                }
                break;
        }
    }

    submitResponse(responderID: SocketID) {
        let responder = this.players[responderID];
        if (!responder) {
            return;
        }

        responder.state = PlayerState.Idle;
        responder.submitted = true;
    }

    getNumEligibleResponders() {
        let numEligibleResponders = 0;

        const possibleResponderIDs = this.getCurrentClue()?.isPersonalClue() ? [this.spotlightResponderID] : Object.keys(this.players);

        for (const possibleResponderID of possibleResponderIDs) {
            if (!this.previousResponderIDs.includes(possibleResponderID) && !this.isPlayerAway(possibleResponderID)) {
                numEligibleResponders++;
            }
        }

        return numEligibleResponders;
    }

    // returns false if there's nobody left to respond. players who are only disconnected still count, because they might make it back in time
    hasResponders() {
        return this.currentResponderIDs.some(responderID => this.players[responderID] && !this.players[responderID].queuedForDeletion);
    }

    // returns false if everyone who's still here has already submitted their response
    isWaitingForResponders() {
        return this.currentResponderIDs.some(responderID => this.players[responderID] && !this.players[responderID].submitted && !this.isPlayerAway(responderID));
    }

    // returns true if there's no reason to keep the current response window open
    canFinishResponseWindow() {
        if ((this.state !== SessionState.ClueResponse) && (this.state !== SessionState.WagerResponse)) {
            return false;
        }

        // let the thinking music play all the way through
        if ((this.state === SessionState.ClueResponse) && (this.getCurrentClue()?.bonus === TriviaClueBonus.AllWager)) {
            return false;
        }

        return !this.isWaitingForResponders();
    }

    getNumSubmittedResponders() {
        let submittedResponders = 0;

        for (const responderID of this.currentResponderIDs) {
            const responder = this.players[responderID];
            if (!responder) {
                continue;
            }

            if (responder.submitted) {
                submittedResponders++;
            }
        }

        return submittedResponders;
    }

    // ==========================
    // clue decision logistics
    // ==========================

    // return the next player ID who responded to the current clue and still needs a decision for their response (if there are any such players left)
    findUndecidedResponderID() {
        for (const responderID of this.currentResponderIDs) {
            const responder = this.players[responderID];
            if (!responder || responder.decided) {
                continue;
            }

            return responderID;
        }

        return;
    }

    async getClueDecision(responderID: SocketID, minRevealTimeMs: number = 0) {
        const responderIndex = this.currentResponderIDs.indexOf(responderID);

        let responder = this.players[responderID];
        let decision = TriviaClueDecision.Incorrect;

        if (!responder) {
            return decision;
        }

        const currentCategory = this.getCurrentCategory();
        const currentClue = this.getCurrentClue();
        if (!currentCategory || !currentClue) {
            return decision;
        }

        const clueResponse = responder.responses[PlayerResponseType.Clue];

        try {
            decision = await getClueDecision(currentClue, clueResponse);
        }
        catch (e) {
            throw e;
        }

        const decisionDelayMs = minRevealTimeMs - Date.now();
        if (decisionDelayMs > 0) {
            await new Promise(resolve => setTimeout(resolve, decisionDelayMs));
        }

        // re-resolve the responder in case their socket ID changed while we were waiting on the decision
        if (responderIndex >= 0) {
            responderID = this.currentResponderIDs[responderIndex];
        }

        responder = this.players[responderID];
        if (!responder) {
            return decision;
        }

        const needsMoreDetail = decision === TriviaClueDecision.NeedsMoreDetail;
        const isFollowUpResponse = responder.clueDecisionInfo ? (responder.clueDecisionInfo.decision === TriviaClueDecision.NeedsMoreDetail) : false;

        // don't allow the decision to be "needs more detail" more than once in a row
        if (needsMoreDetail && (isFollowUpResponse || this.getCurrentClue()?.isAllPlayClue())) {
            decision = TriviaClueDecision.Incorrect;
        }

        const clueValue = this.getClueValue(this.getCurrentClue(), responderID, decision);
        const clueDecisionInfo = new TriviaClueDecisionInfo(currentCategory.id, currentCategory.name, currentClue, clueResponse, decision, clueValue);

        responder.clueDecisionInfo = clueDecisionInfo;
        this.getCurrentClue()?.updateClueDecision(responder);

        responder.decided = true;

        if (clueDecisionInfo.decision !== TriviaClueDecision.NeedsMoreDetail) {
            this.updatePlayerScore(responderID, clueDecisionInfo.clueValue, clueDecisionInfo.decision);
        }

        if (!this.getCurrentClue()?.isAllPlayClue()) {
            this.state = SessionState.ReadingClueDecision;
        }

        // no spotlight responder on an all play clue. we just show a list of all the correct responder names
        this.spotlightResponderID = this.getCurrentClue()?.isAllPlayClue() ? "" : responderID;

        return decision;
    }

    // returns true if the decision was successfully reversed
    voteToReverseDecision(voterID: SocketID, responderID: SocketID): boolean {
        // responder is the player whose decision the voter wants to reverse (note, the voter may also be the responder)
        const responder = this.players[responderID];
        if (!responder) {
            return false;
        }

        if (!responder.clueDecisionInfo) {
            return false;
        }

        if (!responder.clueDecisionInfo.reversalVoterIDs.includes(voterID)) {
            responder.clueDecisionInfo.reversalVoterIDs.push(voterID);
        }

        const numVotes = responder.clueDecisionInfo.reversalVoterIDs.length;

        // reversing a decision is a majority rule
        if (numVotes > (this.getConnectedPlayerIDs().length / 2)) {
            return this.reverseDecision(responderID, responder);
        }

        return false;
    }

    // returns true if the decision was successfully reversed
    reverseDecision(responderID: SocketID, responder: Player) {
        if (!responder.clueDecisionInfo || (responder.clueDecisionInfo.decision === TriviaClueDecision.NeedsMoreDetail)) {
            return false;
        }

        const newDecision = (responder.clueDecisionInfo.decision === TriviaClueDecision.Correct) ? TriviaClueDecision.Incorrect : TriviaClueDecision.Correct;

        responder.clueDecisionInfo = new TriviaClueDecisionInfo(responder.clueDecisionInfo.categoryID,
            responder.clueDecisionInfo.categoryName,
            responder.clueDecisionInfo.clue,
            responder.clueDecisionInfo.response,
            newDecision, responder.clueDecisionInfo.clueValue, true);

        let clueValue = responder.clueDecisionInfo.clueValue;

        // double the previous clue value to account for the value that was wrongfully awarded/deducted by the previous decision
        let clueValueModifier = 2;

        // certain clues with bonuses have a different value depending on the clue decision, in those cases we can't just double the value of the old clue decision
        switch (responder.clueDecisionInfo.clue.bonus) {
            case TriviaClueBonus.AllPlay:
                {
                    clueValue = this.getClueValue(responder.clueDecisionInfo.clue, responderID, newDecision);
                    clueValueModifier = 1;
                    responder.clueDecisionInfo.clueValue = clueValue;
                }
                break;
        }

        this.getCurrentClue()?.updateClueDecision(responder);
        this.updatePlayerScore(responderID, clueValue, newDecision, clueValueModifier);

        return true;
    }
}