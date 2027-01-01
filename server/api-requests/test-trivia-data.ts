
import { TriviaCategorySchema, TriviaClueDifficulty, TriviaClueSchema, TriviaFinalClueSchema } from "jparty-shared";

const NUM_TEST_CLUES_PER_DIFFICULTY = 10;

let nextTestCategoryID = 0;
let nextTestClueID = 0;
let nextTestFinalClueID = 0;

function getTestAirDate() {
    return `${new Date().getFullYear()}-01-01`;
}

export function getTestCategorySchema(): TriviaCategorySchema {
    const categoryID = nextTestCategoryID++;

    let clues: TriviaClueSchema[] = [];

    for (let difficulty = TriviaClueDifficulty.Easiest; difficulty <= TriviaClueDifficulty.Hardest; difficulty++) {
        for (let i = 0; i < NUM_TEST_CLUES_PER_DIFFICULTY; i++) {
            const clueID = nextTestClueID++;

            clues.push({
                id: clueID,
                question: `this is test clue #${clueID} at difficulty ${difficulty}. its correct answer is "answer ${clueID}"`,
                answer: `answer ${clueID}`,
                difficulty: difficulty
            });
        }
    }

    return {
        name: `test category #${categoryID}`,
        airings: [{ id: `test_${categoryID}`, air_date: getTestAirDate(), clues: clues }]
    };
}

export function getTestFinalClueSchema(): TriviaFinalClueSchema {
    const finalClueID = nextTestFinalClueID++;

    return {
        id: finalClueID,
        category_name: `test final category #${finalClueID}`,
        question: `this is test final clue #${finalClueID}. its correct answer is "final answer ${finalClueID}"`,
        answer: `final answer ${finalClueID}`,
        air_date: getTestAirDate()
    };
}
