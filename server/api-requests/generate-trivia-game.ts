
import {
    CLUE_DIFFICULTY_DISTRIBUTIONS, FIXED_CLUE_DIFFICULTY_ORDERS,
    getRandomChoice, getRandomNum, getWeightedRandomNum,
    RATED_CLUE_BONUS_POSITION_DISTRIBUTION, TriviaCategory, TriviaCategorySchema,
    TriviaClueBonus, TriviaClue, TriviaClueDifficulty, TriviaCluePosition, TriviaGame, TriviaGameSettings, TriviaRoundSettings, TriviaRound,
} from "jparty-shared";

import { isSameAnswer, normalizeAnswer } from "./clue-decision.js";
import { getRandomCategorySchema, getRandomFinalClueSchema } from "./trivia-db.js";
import { debugLog, formatDebugLog, LogCategory, LogVerbosity } from "../misc/log.js";
import { getCategoryRule } from "../misc/intro-utils.js";
import { getQuotedCategoryTexts } from "../misc/text-utils.js";

const GAME_GENERATION_TIMEOUT_DURATION_MS = 10000;

function checkGameGenerationTimeout(deadlineMs: number) {
    if (Date.now() > deadlineMs) {
        throw new Error(formatDebugLog("the game generation process timed out"));
    }
}

/*
Clue difficulty order:
An array storing the increasing order of clue difficulties that will appear in a category

- For a normal game with 5 clues per category (including every rated game): this order is always: [1, 2, 3, 4, 5]. In other words, each category features one clue of each difficulty
- For an easy game with 3 clues per category (including the party game): this order is always: [1, 2, 3]
- For any other custom game: this order can be weighted to control the difficulty (i.e. [1, 1, 2, 2, 3] for an easier category or [2, 3, 4, 5, 5] for a harder category)
- This system is also how we support categories with more than 5 clues. In order to spread out the difficulty across a longer category the order may look like: [1, 1, 2, 3, 3, 4, 4, 5, 5, 5]
- Difficulty order is found prior to generating the category, then we use it as a filter to specifically select for a category that can accommodate those settings
*/
function rollClueDifficultyOrder(gameSettings: TriviaGameSettings, roundSettings: TriviaRoundSettings): TriviaClueDifficulty[] {
    if (gameSettings.getRating().isRated && (roundSettings.numClues === 1)) {
        return [getRandomChoice([TriviaClueDifficulty.Normal, TriviaClueDifficulty.Hard])];
    }

    const fixedClueDifficultyOrder = FIXED_CLUE_DIFFICULTY_ORDERS[gameSettings.difficulty];
    if (fixedClueDifficultyOrder?.length === roundSettings.numClues) {
        return fixedClueDifficultyOrder;
    }

    const clueDifficultyDistribution = CLUE_DIFFICULTY_DISTRIBUTIONS[gameSettings.difficulty];

    let clueDifficultyOrder: TriviaClueDifficulty[] = [];
    for (let clueIndex = 0; clueIndex < roundSettings.numClues; clueIndex++) {
        clueDifficultyOrder.push(getWeightedRandomNum(clueDifficultyDistribution));
    }

    // clues should appear in increasing order of difficulty (and thus, value) i.e. $200, $400, $600...
    return clueDifficultyOrder.sort((a, b) => { return a - b; });
}

// a category name can be reused for a different idea, i.e. "alphabet soup" has been about both soups and alphabets
// pick one airing, then only mix in others that are about the same thing
function getMixableAirings({ name, airings }: TriviaCategorySchema) {
    const chosenAiring = getRandomChoice(airings);

    // a quotation gimmick or a rule from the intro might only apply to the airing it came from
    if (!chosenAiring.subtype || chosenAiring.intro || getQuotedCategoryTexts(name).length) {
        return [chosenAiring];
    }

    return airings.filter(airing => !airing.intro && (airing.subtype === chosenAiring.subtype));
}

async function generateTriviaCategory(gameSettings: TriviaGameSettings, roundSettings: TriviaRoundSettings, deadlineMs: number) {
    checkGameGenerationTimeout(deadlineMs);

    const clueDifficultyOrder = rollClueDifficultyOrder(gameSettings, roundSettings);

    let categorySchema;

    try {
        categorySchema = await getRandomCategorySchema(gameSettings.minClueYear, gameSettings.maxClueYear, clueDifficultyOrder);
    }
    catch (e) {
        throw e;
    }

    const airings = getMixableAirings(categorySchema);
    const airedClues = airings.flatMap(airing => airing.clues.map(clueSchema => ({ clueSchema: clueSchema, airing: airing })));

    let triviaCategory = new TriviaCategory(categorySchema.name.toLowerCase());
    triviaCategory.rule = airings[0].intro && getCategoryRule(airings[0].intro);

    let usedClues: typeof airedClues = [];

    // some categories repeat an answer on purpose: either it's one of the options in the name (i.e. "earth, wind or fire") or the clues aired together that way
    const canRepeatAnswer = (airedClue: typeof airedClues[number], usedClue: typeof airedClues[number]) => {
        const answerInCategoryName = normalizeAnswer(triviaCategory.name).includes(normalizeAnswer(airedClue.clueSchema.answer));
        return (airedClue.airing === usedClue.airing) || (answerInCategoryName && (airedClue.clueSchema.question !== usedClue.clueSchema.question));
    }

    const isUsableClue = (airedClue: typeof airedClues[number]) => usedClues.every(usedClue =>
        (airedClue.clueSchema.id !== usedClue.clueSchema.id) &&
        (!isSameAnswer(airedClue.clueSchema.answer, usedClue.clueSchema.answer) || canRepeatAnswer(airedClue, usedClue)));

    // generate a clue for each difficulty in the rolled order
    for (let clueIndex = 0; clueIndex < roundSettings.numClues; clueIndex++) {
        const possibleClues = airedClues.filter(airedClue => (airedClue.clueSchema.difficulty === clueDifficultyOrder[clueIndex]) && isUsableClue(airedClue));

        if (!possibleClues.length) {
            debugLog(LogCategory.TriviaDatabase, `ran out of usable clues for "${triviaCategory.name}", trying a different category`, LogVerbosity.Verbose);
            return;
        }

        const airedClue = getRandomChoice(possibleClues);
        const { clueSchema, airing } = airedClue;

        triviaCategory.clues.push(new TriviaClue(clueSchema, clueSchema.difficulty, airing.air_date, roundSettings.clueValueStep, clueIndex));
        usedClues.push(airedClue);
    }

    return triviaCategory;
}

function isFinalWagerRound(roundSettings: TriviaRoundSettings) {
    return (roundSettings.numCategories === 1) &&
        (roundSettings.numClues === 1) &&
        ((roundSettings.clueBonusCounts[TriviaClueBonus.AllWager] || 0) > 0);
}

async function generateFinalWagerCategory(gameSettings: TriviaGameSettings, roundSettings: TriviaRoundSettings) {
    const finalClueSchema = await getRandomFinalClueSchema(gameSettings.minClueYear, gameSettings.maxClueYear);
    if (!finalClueSchema) {
        return;
    }

    let triviaCategory = new TriviaCategory(finalClueSchema.category_name.toLowerCase());
    triviaCategory.clues = [new TriviaClue(finalClueSchema, TriviaClueDifficulty.Hardest, finalClueSchema.air_date, roundSettings.clueValueStep, 0)];

    return triviaCategory;
}

// how many times we'll skip over a category that already appeared in another round. there may not be enough of them to go around if the
// year range is really small, and repeating a category is better than not having a game at all
const MAX_REPEAT_CATEGORY_SKIPS = 20;

// usedCategoryNames is shared by every round in the game
async function generateTriviaRound(gameSettings: TriviaGameSettings, roundSettings: TriviaRoundSettings, usedCategoryNames: Set<string>, deadlineMs: number) {
    let triviaRound = new TriviaRound(roundSettings, []);

    if (isFinalWagerRound(roundSettings)) {
        const finalWagerCategory = await generateFinalWagerCategory(gameSettings, roundSettings);

        if (finalWagerCategory) {
            triviaRound.categories.push(finalWagerCategory);
            return triviaRound;
        }

        debugLog(LogCategory.TriviaDatabase,
            `couldn't find a final clue between ${gameSettings.minClueYear} and ${gameSettings.maxClueYear}, falling back to a normal category`,
            LogVerbosity.Normal);
    }

    let hasQuotationCategory = false;
    let numRepeatCategorySkips = 0;

    while (triviaRound.categories.length < roundSettings.numCategories) {
        checkGameGenerationTimeout(deadlineMs);

        // request everything we still need at once. some of them might not work out, in which case we'll go around again
        const numRemainingCategories = roundSettings.numCategories - triviaRound.categories.length;
        const triviaCategories = await Promise.all(Array.from({ length: numRemainingCategories }, () => generateTriviaCategory(gameSettings, roundSettings, deadlineMs)));

        for (const triviaCategory of triviaCategories) {
            if (!triviaCategory) {
                continue;
            }

            if (triviaRound.categories.some(category => category.name === triviaCategory.name)) {
                continue;
            }

            if (usedCategoryNames.has(triviaCategory.name) && (++numRepeatCategorySkips <= MAX_REPEAT_CATEGORY_SKIPS)) {
                continue;
            }

            if (getQuotedCategoryTexts(triviaCategory.name).length) {
                const roundHasAllWager = (roundSettings.clueBonusCounts[TriviaClueBonus.AllWager] || 0) > 0;
                if (hasQuotationCategory || roundHasAllWager) {
                    continue;
                }

                hasQuotationCategory = true;
            }

            triviaRound.categories.push(triviaCategory);
            usedCategoryNames.add(triviaCategory.name);
        }
    }

    return triviaRound;
}

// rated games prefer their bonuses in the middle of the board. that preference only means something if the round is
// deep enough to have those positions in the first place: a final round is a single clue sitting at position 0
function canUseRatedClueBonusPosition(roundSettings: TriviaRoundSettings) {
    return Object.entries(RATED_CLUE_BONUS_POSITION_DISTRIBUTION)
        .some(([_, weight]) => (parseInt(_) < roundSettings.numClues) && (weight > 0));
}

// apply clue bonuses to the specified number of clues after the game is fully generated from static data
function addClueBonuses(triviaGame: TriviaGame) {
    for (let roundIndex = 0; roundIndex < triviaGame.settings.roundSettings.length; roundIndex++) {
        const roundSettings = triviaGame.settings.roundSettings[roundIndex];

        let usedCategoryIDs: number[] = [];
        let usedCluePositions: string[] = [];

        for (const _ of Object.keys(TriviaClueBonus)) {
            const clueBonus: TriviaClueBonus = parseInt(_);
            const bonusCount = roundSettings.clueBonusCounts[clueBonus];

            // skip any clue bonus that doesn't have a specified count
            if (bonusCount === undefined) {
                continue;
            }

            let cluesAssigned = 0;

            let assignAttempts = 0;
            const maxAssignAttempts = 1000;

            const useRatedCluePosition = triviaGame.settings.getRating().isRated && canUseRatedClueBonusPosition(roundSettings);

            while ((cluesAssigned < bonusCount) && (++assignAttempts <= maxAssignAttempts)) {
                const categoryIndex = getRandomNum(roundSettings.numCategories);
                const clueIndex = useRatedCluePosition ? getWeightedRandomNum(RATED_CLUE_BONUS_POSITION_DISTRIBUTION) : getRandomNum(roundSettings.numClues);

                // our weight RNG may give us an index that doesn't exist within this category
                if (clueIndex >= roundSettings.numClues) {
                    continue;
                }

                // prefer to prevent the same bonus from showing up twice in the same category unless we have no other choice
                if (usedCategoryIDs.includes(categoryIndex) && usedCategoryIDs.length < roundSettings.numCategories) {
                    continue;
                }

                let position = { categoryIndex: categoryIndex, clueIndex: clueIndex } as TriviaCluePosition;

                if (usedCluePositions.includes(JSON.stringify(position))) {
                    continue;
                }

                const categoryName = triviaGame.rounds[roundIndex].categories[categoryIndex].name;
                const clueValue = triviaGame.rounds[roundIndex].categories[categoryIndex].clues[clueIndex].value;

                debugLog(LogCategory.TriviaDatabase, `adding ${TriviaClueBonus[clueBonus]} to \"${categoryName}\" for $${clueValue}`, LogVerbosity.Verbose);

                triviaGame.rounds[roundIndex].categories[categoryIndex].clues[clueIndex].bonus = clueBonus;

                usedCategoryIDs.push(categoryIndex);
                usedCluePositions.push(JSON.stringify(position));
                cluesAssigned++;
            }

            if (cluesAssigned < bonusCount) {
                debugLog(LogCategory.TriviaDatabase,
                    `failed to add ${bonusCount - cluesAssigned}/${bonusCount} ${TriviaClueBonus[clueBonus]} bonuses to round ${roundIndex + 1}`,
                    LogVerbosity.Normal);
            }
        }
    }
}

export async function generateTriviaGame(gameSettings: TriviaGameSettings) {

    debugLog(LogCategory.TriviaDatabase, `started generating trivia game`, LogVerbosity.Normal);

    let triviaGame = new TriviaGame(gameSettings, []);

    // terminate this game generation attempt if it takes too long
    const deadlineMs = Date.now() + GAME_GENERATION_TIMEOUT_DURATION_MS;

    const usedCategoryNames = new Set<string>();
    triviaGame.rounds = await Promise.all(gameSettings.roundSettings.map(roundSettings => generateTriviaRound(gameSettings, roundSettings, usedCategoryNames, deadlineMs)));

    debugLog(LogCategory.TriviaDatabase, `finished generating trivia game`, LogVerbosity.Normal);
    debugLog(LogCategory.TriviaDatabase, triviaGame, LogVerbosity.VeryVerbose);

    addClueBonuses(triviaGame);

    return triviaGame;
}