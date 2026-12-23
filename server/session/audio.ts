
import {
    ALL_PLAY_REVEAL_CLUE_DECISION_VOICE_LINES, AudioType, CLEARED_CATEGORY_PROMPT_CLUE_SELECTION_VOICE_LINES,
    DISPLAY_CORRECT_ANSWER_VOICE_LINES, FIRST_PROMPT_CLUE_SELECTION_VOICE_LINES, FIRST_WAGER_BONUS_VOICE_LINES, getOrdinalString,
    getRandomChoiceNoRepeat, HostServerSocket,
    INTRODUCE_ALL_WAGER_CLUE_VOICE_LINES, INTRODUCE_CATEGORIES_VOICE_LINES, LAST_WAGER_BONUS_VOICE_LINES, LEADERBOARD_GAME_OVER_VOICE_LINES, LEADERBOARD_TYPE_DISPLAY_NAMES,
    PROMPT_CLUE_SELECTION_VOICE_LINES, QUOTED_LETTER_CATEGORY_VOICE_LINES, QUOTED_MULTIPLE_CATEGORY_VOICE_LINES, QUOTED_OTHER_CATEGORY_VOICE_LINES,
    QUOTED_WORD_CATEGORY_VOICE_LINES, READ_CLUE_SELECTION_VOICE_LINE, READ_FIRST_CATEGORY_NAME_VOICE_LINE, READ_LAST_CATEGORY_NAME_VOICE_LINES,
    READ_MIDDLE_CATEGORY_NAME_VOICE_LINES, REVEAL_ALL_WAGER_CATEGORY_VOICE_LINE, SECOND_WAGER_BONUS_VOICE_LINES, SESSION_ANNOUNCEMENT_VOICE_LINES,
    SessionAnnouncement, SessionState, TOSSUP_REVEAL_CLUE_DECISION_VOICE_LINES, TriviaCategory, TriviaClue, TriviaClueBonus, TriviaClueDecision, TriviaRound,
    VoiceLineType, VoiceLineVariable, WELCOME_VOICE_LINES,
} from "jparty-shared";

import { Session } from "./session.js";
import { getSession } from "./session-utils.js";
import { preloadVoiceAudio, shouldStreamVoiceAudio } from "../api-requests/tts.js";
import { io } from "../controller.js";
import { debugLog, LogCategory, LogVerbosity } from "../misc/log.js";
import { formatSpokenVoiceLine, getQuotedCategoryTexts } from "../misc/text-utils.js";

export function playAudio(sessionName: string, audioType: AudioType) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    io.to(Object.keys(session.hosts)).emit(HostServerSocket.PlayAudio, audioType);
}

function joinQuotedCategoryTexts(quotedTexts: string[]) {
    if (quotedTexts.length <= 1) {
        return quotedTexts[0] || "";
    }

    return `${quotedTexts.slice(0, -1).join(", ")} and ${quotedTexts[quotedTexts.length - 1]}`;
}

function getClueSelectionVoiceLine(category: TriviaCategory, clue: TriviaClue) {
    const voiceLine = READ_CLUE_SELECTION_VOICE_LINE
        .replace(VoiceLineVariable.CategoryName, category.name)
        .replace(VoiceLineVariable.ClueValue, `${clue.value}`);

    return formatSpokenVoiceLine(voiceLine, VoiceLineType.ReadClueSelection);
}

// decide exactly what to say, using the current state of the session
function buildVoiceLine(sessionName: string, session: Session, type: VoiceLineType, readingCategoryIndex: number = session.readingCategoryIndex) {
    let voiceLine: string = "";

    const readingCategoryName = session.getCurrentRound()?.categories[readingCategoryIndex]?.name;

    switch (type) {
        case VoiceLineType.IntroduceCategories:
            {
                voiceLine = getRandomChoiceNoRepeat(INTRODUCE_CATEGORIES_VOICE_LINES);

                // tack on an extra line welcoming players to the game
                if (session.roundIndex === 0) {
                    voiceLine = `${getRandomChoiceNoRepeat(WELCOME_VOICE_LINES)} ${voiceLine}`;
                }
            }
            break;
        case VoiceLineType.ReadCategoryName:
            {
                const currentRound = session.getCurrentRound();
                if (!currentRound) {
                    break;
                }

                if (readingCategoryIndex === 0) {
                    voiceLine = READ_FIRST_CATEGORY_NAME_VOICE_LINE;
                }
                else if (readingCategoryIndex === (currentRound.settings.numCategories - 1)) {
                    voiceLine = getRandomChoiceNoRepeat(READ_LAST_CATEGORY_NAME_VOICE_LINES);
                }
                else {
                    voiceLine = getRandomChoiceNoRepeat(READ_MIDDLE_CATEGORY_NAME_VOICE_LINES);
                }

                const quotedTexts = getQuotedCategoryTexts(readingCategoryName || "");
                if (quotedTexts.length > 1) {
                    voiceLine += `. ${getRandomChoiceNoRepeat(QUOTED_MULTIPLE_CATEGORY_VOICE_LINES)}`;
                }
                else if (quotedTexts.length === 1) {
                    const quotedText = quotedTexts[0];

                    if (/^[a-z]$/i.test(quotedText)) {
                        voiceLine += `. ${getRandomChoiceNoRepeat(QUOTED_LETTER_CATEGORY_VOICE_LINES)}`;
                    }
                    else if (/^[a-z]+$/i.test(quotedText)) {
                        voiceLine += `. ${getRandomChoiceNoRepeat(QUOTED_WORD_CATEGORY_VOICE_LINES)}`;
                    }
                    else {
                        voiceLine += `. ${getRandomChoiceNoRepeat(QUOTED_OTHER_CATEGORY_VOICE_LINES)}`;
                    }
                }
            }
            break;
        case VoiceLineType.Announcement:
            {
                if (session.currentAnnouncement === undefined) {
                    debugLog(LogCategory.Voice, "early out. session didn't have a current announcement", LogVerbosity.Verbose);
                    break;
                }

                if (session.currentAnnouncement === SessionAnnouncement.ClueBonusWager) {
                    if (session.wagerBonusCount <= 1) {
                        voiceLine = getRandomChoiceNoRepeat(FIRST_WAGER_BONUS_VOICE_LINES);
                    }
                    else if (session.wagerBonusCount === 2) {
                        voiceLine = getRandomChoiceNoRepeat(SECOND_WAGER_BONUS_VOICE_LINES);
                    }
                    else {
                        voiceLine = getRandomChoiceNoRepeat(LAST_WAGER_BONUS_VOICE_LINES);
                    }
                }
                else if ((session.currentAnnouncement === SessionAnnouncement.GameOver) && session.getCurrentLeader()?.claimedLeaderboardSpot) {
                    voiceLine = getRandomChoiceNoRepeat(LEADERBOARD_GAME_OVER_VOICE_LINES);
                }
                else {
                    voiceLine = getRandomChoiceNoRepeat(SESSION_ANNOUNCEMENT_VOICE_LINES[session.currentAnnouncement]);
                }
            }
            break;
        case VoiceLineType.PromptClueSelection:
            {
                const clueSelector = session.players[session.clueSelectorID];
                if (!clueSelector) {
                    debugLog(LogCategory.Voice, "early out. session didn't have a clue selector", LogVerbosity.Verbose);
                    break;
                }

                const finalCluePosition = session.getCurrentRound()?.getFinalCluePosition();
                if (finalCluePosition) {
                    debugLog(LogCategory.Voice, "early out. trying to prompt clue selection on the final clue", LogVerbosity.Verbose);
                    break;
                }

                const currentCategory = session.getCurrentCategory();
                const currentClue = session.getCurrentClue();

                const keptControlAfterWagerBonus = (currentClue?.bonus === TriviaClueBonus.Wager) &&
                    (clueSelector.clueDecisionInfo?.clue.id === currentClue.id);

                if (currentCategory && currentCategory.didPlayerClear(clueSelector.clientID)) {
                    playAudio(sessionName, AudioType.Applause);
                    voiceLine = getRandomChoiceNoRepeat(CLEARED_CATEGORY_PROMPT_CLUE_SELECTION_VOICE_LINES);
                }
                else if (session.hasNewClueSelector() || keptControlAfterWagerBonus) {
                    const plannedVoiceLine = session.plannedVoiceLines.get(getClueSelectorKey(clueSelector.name));
                    if (plannedVoiceLine) {
                        session.plannedVoiceLines.delete(getClueSelectorKey(clueSelector.name));
                        return plannedVoiceLine;
                    }

                    voiceLine = getRandomChoiceNoRepeat(session.isFirstClueSelection() ?
                        FIRST_PROMPT_CLUE_SELECTION_VOICE_LINES : PROMPT_CLUE_SELECTION_VOICE_LINES);
                }
            }
            break;
        // the previous clue selector left, or something else went wrong, and someone new has to take over. this has nothing to do with how the
        // last clue went, so don't congratulate anyone for it
        case VoiceLineType.ClueSelectorChanged:
            {
                if (!session.players[session.clueSelectorID]) {
                    debugLog(LogCategory.Voice, "early out. session didn't have a clue selector", LogVerbosity.Verbose);
                    break;
                }

                voiceLine = getRandomChoiceNoRepeat(session.isFirstClueSelection() ?
                    FIRST_PROMPT_CLUE_SELECTION_VOICE_LINES : PROMPT_CLUE_SELECTION_VOICE_LINES);
            }
            break;
        case VoiceLineType.ReadClueSelection:
            {
                const category = session.getCurrentCategory();
                const clue = session.getCurrentClue();
                if (category && clue) {
                    return getClueSelectionVoiceLine(category, clue);
                }
            }
            break;
        case VoiceLineType.ReadClue:
            {
                const clue = session.getCurrentClue();
                if (clue) {
                    voiceLine = clue.question;
                }
            }
            break;
        case VoiceLineType.RevealClueDecision:
            {
                const spotlightResponder = session.players[session.spotlightResponderID];
                if (!spotlightResponder || !spotlightResponder.clueDecisionInfo) {
                    debugLog(LogCategory.Voice, "early out. session didn't have a valid spotlight responder", LogVerbosity.Verbose);
                    break;
                }

                if (session.getCurrentClue()?.isAllPlayClue()) {
                    voiceLine = getRandomChoiceNoRepeat(ALL_PLAY_REVEAL_CLUE_DECISION_VOICE_LINES[spotlightResponder.clueDecisionInfo.decision]);
                }
                else {
                    voiceLine = getRandomChoiceNoRepeat(TOSSUP_REVEAL_CLUE_DECISION_VOICE_LINES[spotlightResponder.clueDecisionInfo.decision]);
                }
            }
            break;
        case VoiceLineType.ShowCorrectAnswer:
            {
                voiceLine = getRandomChoiceNoRepeat(DISPLAY_CORRECT_ANSWER_VOICE_LINES);
            }
            break;
        case VoiceLineType.RevealAllWagerCategory:
            {
                voiceLine = REVEAL_ALL_WAGER_CATEGORY_VOICE_LINE;
            }
            break;
        case VoiceLineType.IntroduceAllWagerClue:
            {
                voiceLine = getRandomChoiceNoRepeat(INTRODUCE_ALL_WAGER_CLUE_VOICE_LINES);
            }
            break;
    }

    if (!voiceLine) {
        return "";
    }

    voiceLine = voiceLine.replace(VoiceLineVariable.RoundNumber, `${session.roundIndex + 1}`);

    if (readingCategoryName) {
        voiceLine = voiceLine.replace(VoiceLineVariable.ReadingCategoryName, readingCategoryName);

        const quotedTexts = getQuotedCategoryTexts(readingCategoryName);
        if (quotedTexts.length) {
            voiceLine = voiceLine.replace(VoiceLineVariable.QuotedCategoryText, joinQuotedCategoryTexts(quotedTexts));
        }
    }

    const categoryName = session.getCurrentCategory()?.name;
    if (categoryName) {
        voiceLine = voiceLine.replace(VoiceLineVariable.CategoryName, categoryName);
    }

    const clue = session.getCurrentClue();
    if (clue) {
        voiceLine = voiceLine.replace(VoiceLineVariable.ClueValue, `${clue.value}`);
        voiceLine = voiceLine.replace(VoiceLineVariable.ClueAnswer, clue.answer);
    }

    const clueSelector = session.players[session.clueSelectorID];
    if (clueSelector) {
        voiceLine = voiceLine.replace(VoiceLineVariable.ClueSelectorName, clueSelector.name);
    }

    const spotlightResponder = session.players[session.spotlightResponderID];
    if (spotlightResponder) {
        voiceLine = voiceLine.replace(VoiceLineVariable.SpotlightResponderName, spotlightResponder.name);
    }

    const leader = session.getCurrentLeader();
    if (leader) {
        voiceLine = voiceLine.replace(VoiceLineVariable.LeaderName, leader.name);
        voiceLine = voiceLine.replace(VoiceLineVariable.LeaderScore, `${leader.score} dollars`);

        const claimedSpot = leader.claimedLeaderboardSpot;
        if (claimedSpot) {
            voiceLine = voiceLine.replace(VoiceLineVariable.ClaimedLeaderboardSpot, `the ${getOrdinalString(claimedSpot.spot)} spot on the ${LEADERBOARD_TYPE_DISPLAY_NAMES[claimedSpot.type]} leaderboard`);
        }
    }

    return formatSpokenVoiceLine(voiceLine, type);
}

// some voice lines are randomized, so we have to settle on what we're going to say in order to preload it
function planVoiceLine(sessionName: string, session: Session, type: VoiceLineType, id: number, readingCategoryIndex?: number) {
    const key = `${type}:${id}`;

    let voiceLine = session.plannedVoiceLines.get(key);
    if (!voiceLine) {
        voiceLine = buildVoiceLine(sessionName, session, type, readingCategoryIndex);
        session.plannedVoiceLines.set(key, voiceLine);
    }

    return voiceLine;
}

// a player might not end up selecting the next clue, so what we plan to say to them can't be tied to a specific clue
function getClueSelectorKey(playerName: string) {
    return `selector:${playerName}`;
}

function planClueSelectorVoiceLine(session: Session, playerName: string) {
    const key = getClueSelectorKey(playerName);

    let voiceLine = session.plannedVoiceLines.get(key);
    if (!voiceLine) {
        voiceLine = formatSpokenVoiceLine(
            getRandomChoiceNoRepeat(PROMPT_CLUE_SELECTION_VOICE_LINES).replace(VoiceLineVariable.ClueSelectorName, playerName), VoiceLineType.PromptClueSelection);
        session.plannedVoiceLines.set(key, voiceLine);
    }

    return voiceLine;
}

function getPlannedVoiceLineID(session: Session, type: VoiceLineType) {
    switch (type) {
        case VoiceLineType.IntroduceCategories:
            return session.roundIndex;
        case VoiceLineType.ReadCategoryName:
            return session.getReadingCategory()?.id;
        default:
            return session.getCurrentClue()?.id;
    }
}

function takePlannedVoiceLine(session: Session, type: VoiceLineType) {
    const key = `${type}:${getPlannedVoiceLineID(session, type)}`;

    const voiceLine = session.plannedVoiceLines.get(key);
    session.plannedVoiceLines.delete(key);

    return voiceLine;
}

function preloadSessionVoiceLines(sessionName: string, session: Session, voiceLines: string[]) {
    const voiceType = session.voiceType;

    // there's a lot to load, so stop if it turns out that we aren't going to need it anymore
    return preloadVoiceAudio(voiceType, voiceLines, () => (getSession(sessionName) === session) && (session.voiceType === voiceType));
}

// the very first voice line plays as soon as the game starts. start loading it while everyone is still joining
export function preloadWelcomeVoiceLine(sessionName: string) {
    const session = getSession(sessionName);
    if (!session || (session.state !== SessionState.Lobby) || !Object.keys(session.players).length || !shouldStreamVoiceAudio(session.voiceType)) {
        return;
    }

    preloadSessionVoiceLines(sessionName, session, [planVoiceLine(sessionName, session, VoiceLineType.IntroduceCategories, session.roundIndex)]);
}

// get a head start on everything we already know we'll need to say in the current round
export function preloadRoundVoiceLines(sessionName: string) {
    const session = getSession(sessionName);
    const currentRound = session?.getCurrentRound();
    if (!session || !currentRound || !shouldStreamVoiceAudio(session.voiceType)) {
        return;
    }

    session.plannedVoiceLines.clear();

    const voiceLines = INTRODUCE_CATEGORIES_VOICE_LINES.map(voiceLine => formatSpokenVoiceLine(voiceLine, VoiceLineType.IntroduceCategories));

    for (let categoryIndex = 0; categoryIndex < currentRound.categories.length; categoryIndex++) {
        voiceLines.push(planVoiceLine(sessionName, session, VoiceLineType.ReadCategoryName, currentRound.categories[categoryIndex].id, categoryIndex));
    }

    voiceLines.push(...getRemainingRoundVoiceLines(currentRound));

    preloadSessionVoiceLines(sessionName, session, voiceLines);
}

// the host just switched to a different voice, so load everything that hasn't been said yet all over again
export function reloadVoiceLines(sessionName: string) {
    const session = getSession(sessionName);
    if (!session || (session.state === SessionState.GameOver) || !shouldStreamVoiceAudio(session.voiceType)) {
        return;
    }

    if (session.state === SessionState.Lobby) {
        preloadWelcomeVoiceLine(sessionName);
        return;
    }

    const currentRound = session.getCurrentRound();
    if (!currentRound) {
        return;
    }

    // if the last voice didn't need to be preloaded, then we haven't planned any of these yet
    if (session.state === SessionState.ReadingCategoryNames) {
        for (let categoryIndex = session.readingCategoryIndex + 1; categoryIndex < currentRound.categories.length; categoryIndex++) {
            planVoiceLine(sessionName, session, VoiceLineType.ReadCategoryName, currentRound.categories[categoryIndex].id, categoryIndex);
        }
    }

    preloadSessionVoiceLines(sessionName, session, [...session.plannedVoiceLines.values(), ...getRemainingRoundVoiceLines(currentRound)]);
}

function getRemainingRoundVoiceLines(currentRound: TriviaRound) {
    const voiceLines: string[] = [];

    // clue selections are read aloud as soon as they're made. there's no time to load them by then, so be ready for all of them
    for (let clueIndex = 0; clueIndex < currentRound.settings.numClues; clueIndex++) {
        for (const category of currentRound.categories) {
            const clue = category.clues[clueIndex];
            if (clue && !clue.bonus && !clue.completed) {
                voiceLines.push(getClueSelectionVoiceLine(category, clue));
            }
        }
    }

    // these are shared between every game, so they usually won't need to be requested again
    for (const decision of [TriviaClueDecision.Correct, TriviaClueDecision.Incorrect, TriviaClueDecision.NeedsMoreDetail]) {
        const sharedVoiceLines = TOSSUP_REVEAL_CLUE_DECISION_VOICE_LINES[decision].filter(voiceLine => !voiceLine.includes(VoiceLineVariable.SpotlightResponderName));
        voiceLines.push(...sharedVoiceLines.map(voiceLine => formatSpokenVoiceLine(voiceLine, VoiceLineType.RevealClueDecision)));
    }

    return voiceLines;
}

// a clue was just selected. use the time before we start reading it to load everything we'll need to say about it
export function preloadClueVoiceLines(sessionName: string) {
    const session = getSession(sessionName);
    const clue = session?.getCurrentClue();
    if (!session || !clue || !shouldStreamVoiceAudio(session.voiceType)) {
        return;
    }

    preloadSessionVoiceLines(sessionName, session, [
        buildVoiceLine(sessionName, session, VoiceLineType.ReadClue),
        planVoiceLine(sessionName, session, VoiceLineType.ShowCorrectAnswer, clue.id)
    ]);
}

// a player is about to respond to a clue. use the time it takes them to do that to load anything we might need to say to them by name afterwards
export function preloadResponderVoiceLines(sessionName: string) {
    const session = getSession(sessionName);
    const responder = session?.players[session.spotlightResponderID];
    if (!session || !responder || !shouldStreamVoiceAudio(session.voiceType)) {
        return;
    }

    const needsMoreDetailVoiceLines = TOSSUP_REVEAL_CLUE_DECISION_VOICE_LINES[TriviaClueDecision.NeedsMoreDetail]
        .filter(voiceLine => voiceLine.includes(VoiceLineVariable.SpotlightResponderName))
        .map(voiceLine => formatSpokenVoiceLine(voiceLine.replace(VoiceLineVariable.SpotlightResponderName, responder.name), VoiceLineType.RevealClueDecision));

    preloadSessionVoiceLines(sessionName, session, [planClueSelectorVoiceLine(session, responder.name), ...needsMoreDetailVoiceLines]);
}

export function playVoiceLine(sessionName: string, type: VoiceLineType, delayMs: number = 0) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    debugLog(LogCategory.Voice, `playing voice line of type: ${VoiceLineType[type]}`, LogVerbosity.Verbose);

    const voiceLine = takePlannedVoiceLine(session, type) || buildVoiceLine(sessionName, session, type);
    if (!voiceLine) {
        debugLog(LogCategory.Voice, "early out. no valid voice line", LogVerbosity.Verbose);
        return;
    }

    session.setCurrentVoiceLine(voiceLine);

    debugLog(LogCategory.Voice, `final spoken voice line: \"${voiceLine}\"`, LogVerbosity.Verbose);

    const streamAudio = shouldStreamVoiceAudio(session.voiceType);

    // a delay gives whatever is currently happening some room to breathe before the host starts talking over it
    const emitPlayVoice = () => {
        let session = getSession(sessionName);
        if (!session || (session.currentVoiceLine !== voiceLine)) {
            return;
        }

        io.to(Object.keys(session.hosts)).emit(HostServerSocket.PlayVoice, session.voiceType, voiceLine, streamAudio, session.voiceSpeed);
    }

    if (delayMs > 0) {
        setTimeout(emitPlayVoice, delayMs);
    }
    else {
        emitPlayVoice();
    }
}