import { SessionPlayers, SocketID } from "jparty-shared";

import { getClientID } from "./client-utils";
import { socket } from "./socket";

let lastKnownPlayerID: SocketID = "";

// find the player that belongs to this client. our socket ID disappears when we disconnect, and it'll be different once we're back. until the server has
// caught up with that we're still listed under our old ID, so fall back on that. a player should never lose their screen just because their connection dropped
export function getOwnPlayerID(sessionPlayers: SessionPlayers): SocketID | undefined {
    if (socket.id && sessionPlayers[socket.id]) {
        lastKnownPlayerID = socket.id;
        return socket.id;
    }

    if (sessionPlayers[lastKnownPlayerID]) {
        return lastKnownPlayerID;
    }

    return Object.keys(sessionPlayers).find(playerID => sessionPlayers[playerID].clientID === getClientID());
}
