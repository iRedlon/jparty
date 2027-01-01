
import { debugLog, LogCategory, logError, LogVerbosity } from "./log.js";

export enum TelemetryEvent {
    GameStarted = "game_started",
    GameFinished = "game_finished",
    PlayerJoined = "player_joined",
    PlayerPlayed = "player_played",
    PlayerLeft = "player_left",
    ClueDecision = "clue_decision",
    LeaderboardChange = "leaderboard_change"
}

const GA_ENDPOINT = "https://www.google-analytics.com/mp/collect";

const MAX_PARAM_VALUE_LENGTH = 100;

// GA only counts a user as active if we report some amount of engagement time
const ENGAGEMENT_TIME_MS = 1;

// treat each session as a distinct GA user so that "total users" really means "total sessions"
export function sendTelemetryEvent(event: TelemetryEvent, sessionName: string, params: Record<string, string | number> = {}) {
    sendEvent(event, sessionName, sessionName, params);
}

// the one event where a GA user is an actual player (or at least their browser), so "total users" for this event is our number of unique players
export function sendPlayerPlayedEvent(sessionName: string, clientID: string) {
    sendEvent(TelemetryEvent.PlayerPlayed, sessionName, clientID, { engagement_time_msec: ENGAGEMENT_TIME_MS });
}

function sendEvent(event: TelemetryEvent, sessionName: string, userID: string, params: Record<string, string | number>) {
    const measurementID = process.env.GA_MEASUREMENT_ID;
    const apiSecret = process.env.GA_API_SECRET;

    // leaving these unset disables telemetry entirely
    if (!measurementID || !apiSecret) {
        return;
    }

    for (const key in params) {
        const value = params[key];
        if ((typeof value === "string") && (value.length > MAX_PARAM_VALUE_LENGTH)) {
            params[key] = value.slice(0, MAX_PARAM_VALUE_LENGTH);
        }
    }

    const body = JSON.stringify({
        client_id: userID,
        events: [{
            name: event,
            params: { session_name: sessionName, ...params }
        }]
    });

    debugLog(LogCategory.Telemetry, `sending telemetry event: ${event}`, LogVerbosity.Verbose);
    debugLog(LogCategory.Telemetry, body, LogVerbosity.VeryVerbose);

    fetch(`${GA_ENDPOINT}?measurement_id=${measurementID}&api_secret=${apiSecret}`, { method: "POST", body }).catch(e => logError(LogCategory.Telemetry, `failed to send telemetry event: ${event}`, e, sessionName));
}
