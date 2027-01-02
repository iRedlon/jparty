
import cleanTextUtils from "clean-text-utils";
import { VoiceLineType } from "jparty-shared";
import { containsProfanities, isProfane } from "no-profanity";
import { englishDataset, englishRecommendedTransformers, RegExpMatcher } from "obscenity";

const MAX_PLAYER_NAME_LENGTH = 20;
const MAX_RESPONSE_LENGTH = 50;

const profanityMatcher = new RegExpMatcher({
    ...englishDataset.build(),
    ...englishRecommendedTransformers
});

const LEET_SUBSTITUTIONS: Record<string, string> = {
    "@": "a", "4": "a", "3": "e", "1": "i", "!": "i", "0": "o", "$": "s", "5": "s", "7": "t", "+": "t"
};

function normalizeLeetspeak(text: string) {
    return text.toLowerCase().replace(/[@431!0$57+]/g, char => LEET_SUBSTITUTIONS[char]);
}

export interface ValidationResults {
    isValid: boolean,
    invalidReason?: string
}

export function formatText(text: string) {
    // strip HTML tags
    text = text.replace(/<[^>]*>?/gm, "");

    // strip quote escapes AKA backslashes
    text = text.replace(/\\/g, "");

    text = cleanTextUtils.strip.emoji(text);

    text = cleanTextUtils.replace.exoticChars(text);
    text = cleanTextUtils.strip.nonASCII(text);
    text = cleanTextUtils.strip.extraSpace(text);

    return text;
}

function formatUnit(amount: string, unit: string) {
    return `${amount} ${unit}${(amount === "1") ? "" : "s"}`;
}

// replace symbols that formatText would otherwise lose, i.e. "8½" -> "8 1/2"
export function spellOutSymbols(text: string) {
    // "⅔", "²/3", and "⁴⁴/₁₀₀"
    text = text.replace(/(\d?)([¼-¾⅐-⅞])/g, (_, digit, fraction) => `${digit && `${digit} `}${fraction.normalize("NFKD")}`);
    text = text.replace(/(?<![a-z)])(\d?)([⁰¹²³⁴-⁹]+)(?=[/⁄][\d₀-₉])/gi, (_, digit, numerator) => `${digit && `${digit} `}${numerator.normalize("NFKD")}`);
    text = text.replace(/⁄/g, "/");

    // "º" and "⁰" are often used in place of a real degree sign
    text = text.replace(/(\d+(?:[.,]\d+)*)\s?(?:[°º]|⁰(?![⁰¹²³⁴-⁹]))([\da-z]?)/gi, (_, amount, nextCharacter) => `${formatUnit(amount, "degree")}${nextCharacter && ` ${nextCharacter}`}`);
    text = text.replace(/°/g, " degrees");

    text = text.replace(/(\d+(?:[.,]\d+)*)\s?¢/g, (_, amount) => formatUnit(amount, "cent"));
    text = text.replace(/([£€])\s?(\d+(?:[.,]\d+)*(?: (?:thousand|million|billion|trillion)\b)?)/gi, (_, symbol, amount) => formatUnit(amount, (symbol === "£") ? "pound" : "euro"));

    text = text.replace(/(?<=\d\s*)×(?=\s*\d)/g, "x");
    text = text.replace(/(?<=[\da-z])\s*÷\s*(?=[\da-z])/gi, " divided by ");
    text = text.replace(/(?<=\S)\s*≠\s*(?=\S)/g, " not equal to ");
    text = text.replace(/√\s*(?=[\da-z(])/gi, "square root of ");
    text = text.replace(/(?<=[\da-z])π/gi, " π").replace(/π(?=[\da-z])/gi, "π ").replace(/π/g, "pi");

    text = text.replace(/[‐‑−]/g, "-");

    // "WALL•E" but not "M·A·S·H"
    text = text.replace(/(?<=[a-z]{2})[•·](?=[a-z])/gi, "-");

    text = text.replace(/(?<=\bI )[♥❤]/gi, "love");
    text = text.replace(/[♥❤]/g, "heart");

    // redacted text
    text = text.replace(/█/g, "_");

    return text;
}

// "mc²" -> "mc squared"
function spellOutExponents(text: string) {
    return text.replace(/(?<=[\da-z)])([⁰¹²³⁴-⁹]+)([\da-z(]?)/gi, (match, exponent, nextCharacter) => {
        // a lone "¹" is a footnote
        if (exponent === "¹") {
            return match;
        }

        const spokenExponent = (exponent === "²") ? "squared" : (exponent === "³") ? "cubed" : `to the ${exponent.normalize("NFKD")}`;
        return ` ${spokenExponent}${nextCharacter && ` ${nextCharacter}`}`;
    });
}

export function formatClueResponse(response: string) {
    return formatText(spellOutSymbols(response)).slice(0, MAX_RESPONSE_LENGTH);
}

// captures every quoted segment in a category name (i.e. `hollowed "ground"` -> ["ground"])
export function getQuotedCategoryTexts(categoryName: string) {
    return [...categoryName.matchAll(/["“”]([^"“”]+)["“”]/g)].map(match => match[1].trim());
}

export function formatSpokenVoiceLine(text: string, type: VoiceLineType) {
    text = formatText(spellOutExponents(spellOutSymbols(text)));

    // quotation marks shouldn't be spoken or accidentally interrupt the voice's flow
    text = text.replace(/["“”]/g, "");

    // "_____" should be spoken as "blank", and "q___t" as "q blank t"
    text = text.replace(/(?<=([a-z\d])?)_+(?=([a-z\d])?)/gi, (_, before, after) => `${before ? " " : ""}blank${after ? " " : ""}`);

    // "...." shouldn't be spoken but rather, create a pause in speech. leave single periods alone, they could be part of something like "3.5" or "U.S."
    text = text.replace(/\.{2,}/g, ";");

    if (type === VoiceLineType.Announcement) {
        // prefer to say "... for one hundred" instead of "... for one hundred dollars", for example
        text = text.replace("$", "");
    }

    text = text.trim();

    // without any ending punctuation, the voice tends to end abruptly instead of finishing its sentence naturally
    if (text && !/[.?!,:;]\)?$/.test(text)) {
        text += ".";
    }

    return text;
}

export function validatePlayerName(playerName: string): ValidationResults {
    if (!playerName) {
        return { isValid: false, invalidReason: "invalid characters" };
    }

    if (playerName.length > MAX_PLAYER_NAME_LENGTH) {
        return { isValid: false, invalidReason: "too long" };
    }

    const normalizedPlayerName = normalizeLeetspeak(playerName);

    if (profanityMatcher.hasMatch(playerName) || profanityMatcher.hasMatch(normalizedPlayerName)) {
        return { isValid: false, invalidReason: "profanity" };
    }

    if (isProfane(playerName) || isProfane(normalizedPlayerName)) {
        const profanityWords = containsProfanities(playerName);
        const profanityWordsString = profanityWords.map(profanity => `\"${profanity.word}\"`).join(", ");

        return { isValid: false, invalidReason: profanityWordsString ? `profanity: ${profanityWordsString}` : "profanity" };
    }

    return { isValid: true };
}