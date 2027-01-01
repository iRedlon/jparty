
import { QuotationGimmick, TriviaCategory } from "jparty-shared";

import { getQuotedCategoryTexts } from "./text-utils.js";
import { getPossibleAnswers, normalizeAnswer } from "../api-requests/clue-decision.js";

const MAX_SPELLED_OUT_LENGTH = 4;

function hasInitials(answer: string, initials: string) {
    const words = answer.split(" ").filter(word => word !== "and");
    const importantWords = words.filter(word => (word !== "of") && (word !== "the"));

    return [words, importantWords].some(words => words.map(word => word[0]).join("") === initials);
}

// categories with quotation marks in their name usually have a gimmick, i.e. every answer in `gift of "gab"` contains those letters
// the name doesn't say what the gimmick is, so find the most specific one that's true of every answer
export function getQuotationGimmick(category: TriviaCategory): { gimmick: QuotationGimmick, text: string } {
    const quotedTexts = [...new Set(getQuotedCategoryTexts(category.name))];
    const unknownGimmick = { gimmick: QuotationGimmick.Unknown, text: quotedTexts.map(text => `"${text.replace(/\.$/, "")}"`).join(" and ") };

    // `"o-u-g-h"` -> "ough" and `"-ology"` -> "ology"
    const text = normalizeAnswer(quotedTexts[0])
        .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
        .replace(/\b([a-z]) (?=[a-z]\b)/g, "$1");

    if (!text || (quotedTexts.length > 1)) {
        return unknownGimmick;
    }

    const possibleAnswers = category.clues.map(clue => getPossibleAnswers(clue.answer).map(normalizeAnswer));
    const everyAnswer = (condition: (answer: string) => boolean) => possibleAnswers.every(answers => answers.some(condition));

    const spelledOutText = `"${text.toUpperCase().split("").join("-")}"`;

    if ((text.length > 1) && everyAnswer(answer => hasInitials(answer, text))) {
        return { gimmick: QuotationGimmick.Initials, text: spelledOutText };
    }

    if ((text.length > 1) && everyAnswer(answer => ` ${answer} `.includes(` ${text} `))) {
        return { gimmick: QuotationGimmick.Contains, text: /^[a-z]+$/.test(text) ? `the word "${text}"` : `"${text}"` };
    }

    // a few letters from the middle of a word can't be said normally
    const canSpellOut = /^[a-z]+$/.test(text) && (text.length <= MAX_SPELLED_OUT_LENGTH);
    const spokenText = canSpellOut ? `the ${(text.length > 1) ? "letters" : "letter"} ${spelledOutText}` : `"${text}"`;

    if (everyAnswer(answer => answer.startsWith(text))) {
        return { gimmick: QuotationGimmick.StartsWith, text: spokenText };
    }

    if (everyAnswer(answer => answer.endsWith(text))) {
        return { gimmick: QuotationGimmick.EndsWith, text: spokenText };
    }

    if (everyAnswer(answer => answer.includes(` ${text}`) || answer.startsWith(text))) {
        return { gimmick: QuotationGimmick.WordStartsWith, text: spokenText };
    }

    if (everyAnswer(answer => answer.includes(text))) {
        return { gimmick: QuotationGimmick.Contains, text: spokenText };
    }

    return unknownGimmick;
}