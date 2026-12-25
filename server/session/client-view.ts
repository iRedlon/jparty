import { Player, SessionPlayers, SocketID, TriviaCategory, TriviaClue, TriviaClueBonus, TriviaClueDecisionInfo, TriviaRound } from "jparty-shared";


// players only need enough of the board to select a clue. hosts also need to display a clue once it's been selected
export function getClientTriviaClue(clue: TriviaClue, isPlayer: boolean) {
    const hideClue = isPlayer || !clue.completed;

    return {
        ...clue,
        question: hideClue ? "" : clue.question,
        answer: hideClue ? "" : clue.answer,
        bonus: clue.completed ? clue.bonus : TriviaClueBonus.None,
        correctClientIDs: undefined
    } as TriviaClue;
}

export function getClientTriviaRound(round: TriviaRound | undefined, isPlayer: boolean) {
    if (!round) {
        return;
    }

    const categories = round.categories.map(category => {
        return { ...category, clues: category.clues.map(clue => getClientTriviaClue(clue, isPlayer)) } as TriviaCategory;
    });

    return { ...round, categories: categories } as TriviaRound;
}

function getClientDecisionInfo(info: TriviaClueDecisionInfo | undefined) {
    if (!info) {
        return;
    }

    return { ...info, clue: { ...info.clue, question: "", answer: "", correctClientIDs: undefined } } as TriviaClueDecisionInfo;
}

export function getClientPlayers(players: SessionPlayers, viewingPlayerID?: SocketID) {
    const clientPlayers: SessionPlayers = {};

    for (const playerID in players) {
        const player = players[playerID];
        const hideResponses = (viewingPlayerID !== undefined) && (viewingPlayerID !== playerID);

        clientPlayers[playerID] = {
            ...player,

            clientID: "",

            signatureImageBase64: "",
            signatureCanvasPath: [] as any[],

            responses: hideResponses ? Player.getEmptyResponses() : player.responses,
            clueDecisionInfo: getClientDecisionInfo(player.clueDecisionInfo)
        } as Player;
    }

    return clientPlayers;
}
