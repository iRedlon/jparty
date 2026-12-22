
import { SessionPlayers, SocketID } from "jparty-shared";

import { getClientID } from "./client-utils";
import { socket } from "./socket";

let lastKnownPlayerID: SocketID = "";

// find the player that belongs to this client. our socket ID changes whenever we reconnect, and we're still listed under the old one until the server catches up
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
