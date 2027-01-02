
import { Player } from "./session-constants";
import { TriviaClueBonus, TriviaClueDecision, TriviaClueDifficulty, TriviaSubtype } from "./trivia-game-constants";
import { TriviaGameSettings, TriviaRoundSettings } from "./trivia-game-settings";

export class TriviaGame {
    constructor(
        public settings: TriviaGameSettings,
        public rounds: TriviaRound[]
    ) { }

    static clone(source: TriviaGame) {
        const clonedRounds = source.rounds.map(round => TriviaRound.clone(round));
        return new TriviaGame(TriviaGameSettings.clone(source.settings), clonedRounds);
    }
}

export class TriviaRound {
    constructor(
        public settings: TriviaRoundSettings,
        public categories: TriviaCategory[],
        public completed?: boolean
    ) { }

    static clone(source: TriviaRound) {
        const clonedCategories = source.categories.map(category => TriviaCategory.clone(category));
        return new TriviaRound(TriviaRoundSettings.clone(source.settings), clonedCategories, source.completed);
    }

    getMaxClueValue() {
        return this.settings.numClues * this.settings.clueValueStep;
    }

    // returns the position of the last uncompleted clue in this round, if and only if there is exactly one uncompleted clue remaining
    getFinalCluePosition() {
        let finalCluePosition = new TriviaCluePosition(-1, -1);

        for (let categoryIndex = 0; categoryIndex < this.categories.length; categoryIndex++) {
            const category = this.categories[categoryIndex];

            for (let clueIndex = 0; clueIndex < category.clues.length; clueIndex++) {
                const clue = category.clues[clueIndex];

                if (clue.completed) {
                    continue;
                }

                // if we've already found a valid clue position, we must have more than one uncompleted clue
                if (finalCluePosition.validate()) {
                    return;
                }

                finalCluePosition = new TriviaCluePosition(categoryIndex, clueIndex);
            }
        }

        return finalCluePosition;
    }

    setClueCompleted(categoryIndex: number, clueIndex: number) {
        if (categoryIndex >= this.categories.length) {
            return;
        }

        this.categories[categoryIndex].setClueCompleted(clueIndex);

        // don't bother checking for round completion if this category isn't even complete yet
        if (!this.categories[categoryIndex].completed) {
            return;
        }

        let completedCategories = 0;
        for (const category of this.categories) {
            if (category.completed) {
                completedCategories++;
            }
        }

        this.completed = (completedCategories === this.categories.length);
    }
}

export class TriviaCluePosition {
    constructor(
        public categoryIndex: number,
        public clueIndex: number
    ) { }

    validate() {
        return this.categoryIndex >= 0 && this.clueIndex >= 0;
    }
}

// DO NOT TOUCH: mongo schema
export interface TriviaCategorySchema {
    name: string,
    airings: TriviaCategoryAiringSchema[]
}

// DO NOT TOUCH: mongo schema
export interface TriviaCategoryAiringSchema {
    id: string,
    air_date: string,
    subtype?: TriviaSubtype,
    intro?: string,
    clues: TriviaClueSchema[]
}

export class TriviaCategory {
    name: string;
    // how to play this category, in the host's own words
    rule?: string;
    clues: TriviaClue[];
    completed?: boolean;

    constructor(name?: string, completed?: boolean) {
        // default constructor
        if (name === undefined) {
            return;
        }

        this.name = name;
        this.clues = [];
        this.completed = completed;
    }

    static clone(source: TriviaCategory) {
        source.clues = source.clues.map(clue => TriviaClue.clone(clue));
        return Object.assign(new TriviaCategory(), source);
    }

    setClueCompleted(clueIndex: number) {
        if (clueIndex >= this.clues.length) {
            return;
        }

        this.clues[clueIndex].completed = true;

        let completedClues = 0;
        for (const clue of this.clues) {
            if (clue.completed) {
                completedClues++;
            }
        }

        this.completed = (completedClues === this.clues.length);
    }

    // returns true if this player responded correctly to every clue in this category
    didPlayerClear(clientID: string) {
        if (!this.completed) {
            return false;
        }

        for (let clueIndex = 0; clueIndex < this.clues.length; clueIndex++) {
            const clue = this.clues[clueIndex];

            if (!clue.correctClientIDs || !clue.correctClientIDs.includes(clientID)) {
                return false;
            }
        }

        return true;
    }
}

// DO NOT TOUCH: mongo schema
export interface BaseClueSchema {
    id: number,
    question: string,
    answer: string,
    media?: boolean
}

// DO NOT TOUCH: mongo schema
export interface TriviaClueSchema extends BaseClueSchema {
    difficulty: TriviaClueDifficulty
}

// DO NOT TOUCH: mongo schema
export interface TriviaFinalClueSchema extends BaseClueSchema {
    category_name: string,
    air_date: string,
    intro?: string
}

export class TriviaClue {
    id: number;
    question: string;
    answer: string;
    value: number;
    difficulty: TriviaClueDifficulty;
    year: number;
    bonus: TriviaClueBonus;
    completed?: boolean;
    correctClientIDs?: string[];

    constructor(schema?: BaseClueSchema, difficulty?: TriviaClueDifficulty, airDate?: string, clueValueStep?: number, clueIndex?: number) {
        // default constructor
        if (schema === undefined || difficulty === undefined || airDate === undefined || clueValueStep === undefined || clueIndex === undefined) {
            return;
        }

        this.id = schema.id;
        this.question = schema.question;
        this.answer = schema.answer;
        this.value = clueValueStep * (clueIndex + 1);
        this.difficulty = difficulty;
        this.year = parseInt(airDate.slice(0, 4));
        this.bonus = TriviaClueBonus.None;
    }

    static clone(source: TriviaClue) {
        return Object.assign(new TriviaClue(), source);
    }

    isAllPlayClue() {
        switch (this.bonus) {
            case TriviaClueBonus.AllWager:
            case TriviaClueBonus.AllPlay:
                {
                    return true;
                }
        }

        return false;
    }

    // only the selecting player can attempt a personal clue, even if they get it wrong
    isPersonalClue() {
        switch (this.bonus) {
            case TriviaClueBonus.Wager:
                {
                    return true;
                }
        }

        return false;
    }

    updateClueDecision(responder: Player) {
        if (!this.correctClientIDs) {
            this.correctClientIDs = [];
        }

        if (responder.clueDecisionInfo?.decision === TriviaClueDecision.Correct) {
            this.correctClientIDs.push(responder.clientID);
        }
        else {
            this.correctClientIDs = this.correctClientIDs.filter(correctClientID => correctClientID !== responder.clientID);
        }
    }
}

export class TriviaClueDecisionInfo {
    categoryName: string;
    clue: TriviaClue;
    response: string;
    decision: TriviaClueDecision;
    clueValue: number;
    isReversal: boolean;
    reversalVoterIDs: string[];

    constructor(categoryName: string, clue: TriviaClue, response: string, decision: TriviaClueDecision, clueValue: number, isReversal: boolean = false) {
        this.categoryName = categoryName;
        this.clue = TriviaClue.clone(clue);
        this.response = response;
        this.decision = decision;
        this.clueValue = clueValue;
        this.isReversal = isReversal;
        this.reversalVoterIDs = [];
    }
}
