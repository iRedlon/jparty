import { Player, SessionPlayers, SocketID, TriviaCategory, TriviaClue, TriviaClueBonus, TriviaClueDecisionInfo, TriviaRound } from "jparty-shared";

// anybody can open their browser's dev tools and read everything we send them, so clients should only ever be sent what they're allowed to know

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

    // other players might still get a chance to respond to this clue, so don't give the answer away
    return { ...info, clue: { ...info.clue, question: "", answer: "", correctClientIDs: undefined } } as TriviaClueDecisionInfo;
}

// a player who's viewing this can't see what anyone else is responding with. hosts can see every response
export function getClientPlayers(players: SessionPlayers, viewingPlayerID?: SocketID) {
    const clientPlayers: SessionPlayers = {};

    for (const playerID in players) {
        const player = players[playerID];
        const hideResponses = (viewingPlayerID !== undefined) && (viewingPlayerID !== playerID);

        clientPlayers[playerID] = {
            ...player,

            // knowing a client ID is all it takes to reconnect as that player
            clientID: "",

            // signatures are sent separately (see emitSignaturesUpdate). this is sent constantly, so it needs to stay small
            signatureImageBase64: "",
            signatureCanvasPath: [] as any[],

            responses: hideResponses ? Player.getEmptyResponses() : player.responses,
            clueDecisionInfo: getClientDecisionInfo(player.clueDecisionInfo)
        } as Player;
    }

    return clientPlayers;
}
