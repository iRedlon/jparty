
const MAX_RULE_LENGTH = 150;

// "(Alex: And name the state.)" -> "And name the state."
const HOST_LINE_REGEX = /\([A-Z][\w.'’ -]*: ((?:[^()]|\([^()]*\))*)\)/g;

const RULE_REGEX = new RegExp("\\b(?:respon(?:d|ses?)|letters?|vowels?|anagram\\w*|spell\\w*|rhymes?|dictionary|identify)\\b|" +
    "\\b(?:you(?:'ll| will| have to| need to| must|'re gonna)|(?:we|I)(?:'ll| will)? (?:want|need|give)) |^(?:name|give|tell) ", "i");

// unfinished sentences, guests, and anything that only made sense on the show, i.e. "the $400 clue" or "in our last category"
const UNUSABLE_RULE_REGEX = new RegExp("\\.\\.\\.|…|\\[|^-|-$|\\$\\d|\\bI'm [A-Z]|\\b(?:first|next|last|previous|final) (?:clue|category|one)\\b|\\b(?:column|top to bottom|show you)\\b|" +
    "\\b(?:jeopardy|johnny|clue crew|kelly|alex|ken|mayim|contestants|earlier|tonight|today|tomorrow|soon|maybe|love (?:it|them))\\b|^(?:in )?(?:each|all|every) (?:correct )?responses?\\.?$", "i");

// a host's intro can be anything from a joke to an explanation of the category. returns the explanation, if there is one
export function getCategoryRule(intro: string) {
    for (const [_, line] of intro.matchAll(HOST_LINE_REGEX)) {
        const rule = line.trim().replace(/^(?:(?:and|but|so|now|okay|finally|because|next|then)\b,? )+/i, "");

        if (RULE_REGEX.test(rule) && !UNUSABLE_RULE_REGEX.test(rule) && (rule.length <= MAX_RULE_LENGTH)) {
            return rule;
        }
    }
}
