
import {
    ALL_PLAY_REVEAL_CLUE_DECISION_VOICE_LINES, AudioType, CLEARED_CATEGORY_PROMPT_CLUE_SELECTION_VOICE_LINES,
    DISPLAY_CORRECT_ANSWER_VOICE_LINES, FIRST_PROMPT_CLUE_SELECTION_VOICE_LINES, FIRST_WAGER_BONUS_VOICE_LINES, getOrdinalString,
    getRandomChoiceNoRepeat, HostServerSocket,
    INTRODUCE_ALL_WAGER_CLUE_VOICE_LINES, INTRODUCE_CATEGORIES_VOICE_LINES, LAST_WAGER_BONUS_VOICE_LINES, LEADERBOARD_GAME_OVER_VOICE_LINES, LEADERBOARD_TYPE_DISPLAY_NAMES,
    PROMPT_CLUE_SELECTION_VOICE_LINES, QUOTED_LETTER_CATEGORY_VOICE_LINES, QUOTED_MULTIPLE_CATEGORY_VOICE_LINES, QUOTED_OTHER_CATEGORY_VOICE_LINES,
    QUOTED_WORD_CATEGORY_VOICE_LINES, READ_CLUE_SELECTION_VOICE_LINE, READ_FIRST_CATEGORY_NAME_VOICE_LINE, READ_LAST_CATEGORY_NAME_VOICE_LINES,
    READ_MIDDLE_CATEGORY_NAME_VOICE_LINES, REVEAL_ALL_WAGER_CATEGORY_VOICE_LINE, SECOND_WAGER_BONUS_VOICE_LINES, SESSION_ANNOUNCEMENT_VOICE_LINES,
    SessionAnnouncement, TOSSUP_REVEAL_CLUE_DECISION_VOICE_LINES, TriviaClueBonus,
    VoiceLineType, VoiceLineVariable, WELCOME_VOICE_LINES,
} from "jparty-shared";

import { Session } from "./session.js";
import { getSession } from "./session-utils.js";
import { canUseModernVoice, preloadVoiceAudio } from "../api-requests/tts.js";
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

function buildVoiceLine(sessionName: string, session: Session, type: VoiceLineType) {
    let voiceLine: string = "";

    const readingCategoryName = session.getCurrentRound()?.categories[session.readingCategoryIndex]?.name;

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

                if (session.readingCategoryIndex === 0) {
                    voiceLine = READ_FIRST_CATEGORY_NAME_VOICE_LINE;
                }
                else if (session.readingCategoryIndex === (currentRound.settings.numCategories - 1)) {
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
                    voiceLine = getRandomChoiceNoRepeat(session.isFirstClueSelection() ?
                        FIRST_PROMPT_CLUE_SELECTION_VOICE_LINES : PROMPT_CLUE_SELECTION_VOICE_LINES);
                }
            }
            break;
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
                voiceLine = READ_CLUE_SELECTION_VOICE_LINE;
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

// a clue was just selected. use the time before we start reading it to load its audio, since everyone will be waiting on it in silence
export function preloadClueVoiceLine(sessionName: string) {
    const session = getSession(sessionName);
    if (session && canUseModernVoice(session.voiceType)) {
        preloadVoiceAudio(session, buildVoiceLine(sessionName, session, VoiceLineType.ReadClue));
    }
}

export function playVoiceLine(sessionName: string, type: VoiceLineType, delayMs: number = 0) {
    let session = getSession(sessionName);
    if (!session) {
        return;
    }

    debugLog(LogCategory.Voice, `playing voice line of type: ${VoiceLineType[type]}`, LogVerbosity.Verbose);

    const voiceLine = buildVoiceLine(sessionName, session, type);
    if (!voiceLine) {
        debugLog(LogCategory.Voice, "early out. no valid voice line", LogVerbosity.Verbose);
        return;
    }

    session.setCurrentVoiceLine(voiceLine);

    debugLog(LogCategory.Voice, `final spoken voice line: \"${voiceLine}\"`, LogVerbosity.Verbose);

    const useModernVoice = canUseModernVoice(session.voiceType);

    // a delay gives whatever is currently happening some room to breathe before the host starts talking over it
    const emitPlayVoice = () => {
        let session = getSession(sessionName);
        if (!session || (session.currentVoiceLine !== voiceLine)) {
            return;
        }

        io.to(Object.keys(session.hosts)).emit(HostServerSocket.PlayVoice, session.voiceType, voiceLine, useModernVoice, session.voiceSpeed);
    }

    if (delayMs > 0) {
        setTimeout(emitPlayVoice, delayMs);
    }
    else {
        emitPlayVoice();
    }
}