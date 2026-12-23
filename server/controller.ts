
import compression from "compression";
import dotenv from "dotenv";
import express from "express";
import { createServer } from "http";
import { CheatSocket, ClientSocket, ClientSocketCallback, Feedback, HostSocket, PlayerSocket, ReservedEvent, ServerSocket, SignatureVersions } from "jparty-shared";
import path from "path";
import { Server, Socket } from "socket.io";
import { fileURLToPath } from "url";

import { handleSubmitFeedback } from "./api-requests/feedback.js";
import { warmCategoryIDCache } from "./api-requests/trivia-db.js";
import { streamVoiceAudio } from "./api-requests/tts.js";
import { debugLog, LogCategory, LogVerbosity } from "./misc/log.js";
import handleCheatEvent from "./session/handle-cheat-event.js";
import handleHostEvent from "./session/handle-host-event.js";
import handlePlayerEvent, { handlePlayerAction } from "./session/handle-player-event.js";
import { getSession, handleAttemptReconnect, handleDisconnect, sessions } from "./session/session-utils.js";
//import { resetLeaderboard } from "./api-requests/leaderboard-db.js";

dotenv.config({ quiet: true });

const app = express();
const server = createServer(app);

// a really detailed signature can go over the default message size limit (1MB) which would disconnect the player who drew it
const MAX_MESSAGE_SIZE_BYTES = 4 * 1024 * 1024;

export const io = new Server(server, { pingInterval: 5000, pingTimeout: 8000, maxHttpBufferSize: MAX_MESSAGE_SIZE_BYTES });
const port = process.env.PORT || 3000;

// gzip responses (most importantly the client JS bundle, which every new visitor downloads)
app.use(compression());

// serve react files from the client build folder
let dirname = path.dirname(fileURLToPath(import.meta.url));
const clientBuildPath = path.join(dirname, "../../client/build");

// the name of every file in the assets folder includes a hash of its contents. a file with the same name will never change, so clients can keep it forever
// everything else (most importantly index.html, which decides which assets to use) still needs to be checked for changes every time
app.use("/assets", express.static(path.join(clientBuildPath, "assets"), { immutable: true, maxAge: "1y", index: false }));
app.use(express.static(clientBuildPath));

// serve the QA dashboard
if (process.env.DEBUG_MODE) {
    app.get("/qa", (_req, res) => res.sendFile(path.join(dirname, "../../client/qa-dashboard.html")));
}

app.get("/api/voice", streamVoiceAudio);

io.on(ReservedEvent.Connection, (socket: Socket) => {
    if (process.env.DEBUG_MODE) {
        socket.emit(ServerSocket.EnableDebugMode);
    }

    socket.on(ReservedEvent.Disconnect, () => {
        handleDisconnect(socket);
    });

    // client socket events can be emitted by any client so we don't handle them as host or player events specifically
    // todo: if there ends up being a lot more of these they should be in their own "handle-client-events" file
    socket.on(ClientSocket.AttemptReconnect, (sessionName: string, clientID: string, signatureVersions: SignatureVersions, callback: ClientSocketCallback[ClientSocket.AttemptReconnect]) => {
        handleAttemptReconnect(socket, sessionName, clientID, signatureVersions, callback);
    });

    socket.on(ClientSocket.SubmitFeedback, (feedback: Feedback) => {
        try {
            handleSubmitFeedback(socket, feedback);
        }
        catch (e) {
            console.error(e);
        }
    });

    socket.on(ClientSocket.SyncClock, (rttMs: number | null, callback: ClientSocketCallback[ClientSocket.SyncClock]) => {
        if (typeof callback === "function") {
            callback(Date.now());
        }

        // clients sync their clock on a regular interval, so this also tells us how laggy each player is and whether they're still responsive
        getSession((socket as any).sessionName)?.updatePlayerNetwork(socket.id, rttMs);
    });

    socket.on(ClientSocket.Action, async (actionID: string, event: PlayerSocket, args: any[], callback: ClientSocketCallback[ClientSocket.Action]) => {
        const result = await handlePlayerAction(socket, actionID, event, args);

        if (typeof callback === "function") {
            callback(result);
        }
    });

    socket.onAny((event: string, ...args: any[]) => {
        if (Object.values(ClientSocket).includes(event as ClientSocket)) {
            // handled above
            return;
        }

        if (Object.values(CheatSocket).includes(event as CheatSocket)) {
            if (process.env.DEBUG_MODE) {
                handleCheatEvent(socket, event as CheatSocket);
            }

            return;
        }

        if (Object.values(HostSocket).includes(event as HostSocket)) {
            handleHostEvent(socket, event as HostSocket, ...args);
            return;
        }

        if (Object.values(PlayerSocket).includes(event as PlayerSocket)) {
            handlePlayerEvent(socket, event as PlayerSocket, ...args);
            return;
        }

        debugLog(LogCategory.Server, `couldn't find an event handler for event: ${event}`, LogVerbosity.Normal);
    });
});

server.listen(port, () => debugLog(LogCategory.Server, `server is running at port: ${port}`, LogVerbosity.Normal));

// the first game after a restart shouldn't have to wait for this
warmCategoryIDCache();

// a promise that failed without anybody handling it shouldn't end every game on the server
process.on("unhandledRejection", (error) => console.error(error));

["SIGINT", "SIGTERM", "SIGQUIT", "uncaughtException"].forEach(signal => process.on(signal, (error) => {
    if (error) {
        console.error(error);
    }

    debugLog(LogCategory.Server, `server is shutting down`, LogVerbosity.Normal);

    // if the server is shutting down for any reason, log all of the sessions in progress so we can assess the damage (if any)
    if (process.env.NODE_ENV === "production") {
        try {
            const sessionSnapshots = [...sessions.values()].map(session => ({
                name: session.name,
                state: session.state,
                gameCount: session.gameCount,
                players: Object.values(session.players).map(player => ({ name: player.name, score: player.score }))
            }));

            console.log(JSON.stringify(sessionSnapshots));
        }
        catch (e) {
            console.error(e);
        }
    }

    // finally, cancel any games in progress so all current players are notified
    io.emit(ServerSocket.CancelGame, true);
    
    process.exit();
}));