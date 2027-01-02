
import { AttemptReconnectResult, SessionPlayers, SessionState, SocketID } from "./session-constants";

// events whose names are specifically reserved by socket.io or built-in JS
export enum ReservedEvent {
    Connect = "connect",
    Connection = "connection",
    Disconnect = "disconnect",
    VisibilityChange = "visibilitychange"
}

// each enum below is a list of possible socket messages, labelled by their sender
// the "callback" types define the callback signature for each socket message that uses one

// messages that can be received by any client
export enum ServerSocket {
    EnableDebugMode = "server_enable_debug_mode",
    UpdateSpectatorStatus = "server_update_spectator_status",
    Message = "server_message",
    CancelGame = "server_cancel_game",
    UpdateSessionName = "server_update_session_name",
    UpdateSessionState = "server_update_session_state",
    UpdateSessionPlayers = "server_update_session_players",
    UpdateSession = "server_update_session",
    UpdateSignatures = "server_update_signatures",
    UpdateTriviaRound = "server_update_trivia_round",
    UpdateTriviaClue = "server_update_trivia_clue",
    SelectClue = "server_select_clue",
    UpdateSpotlightResponderID = "server_update_spotlight_responder_id",
    StartTimeout = "server_start_timeout",
    StopTimeout = "server_stop_timeout"
}

export interface SessionUpdate {
    state: SessionState,
    spotlightResponderID: SocketID,
    players: SessionPlayers
}

// signature images are keyed by the public ID of the player who drew them
export type Signatures = Record<string, string>;

// a signature stroke that's still being drawn
export interface SignatureStroke {
    color: string,
    points: string // formatted like the "points" attribute of an svg polyline, on the same scale as a signature image
}

export const SIGNATURE_IMAGE_SIZE_PX = 240;
export const SIGNATURE_STROKE_WIDTH_PX = 4;

export enum ActionResult {
    Accepted,
    Rejected,
    NotInSession
}

export enum ClientSocket {
    AttemptReconnect = "client_attempt_reconnect",
    SubmitFeedback = "client_submit_feedback",
    SyncClock = "client_sync_clock",
    Action = "client_action"
}

export type ClientSocketCallback = {
    [ClientSocket.AttemptReconnect]: (result: AttemptReconnectResult) => any;
    [ClientSocket.SyncClock]: (serverTimeMs: number) => any;
    [ClientSocket.Action]: (result: ActionResult) => any;
}

export enum HostSocket {
    Connect = "host_connect",
    UpdateGameSettingsPreset = "host_update_game_settings_preset",
    UpdateClueYearRange = "host_update_clue_year_range",
    UpdateVoiceType = "host_update_voice_type",
    UpdateVoiceSpeed = "host_update_voice_speed",
    UpdateVoiceDuration = "host_update_voice_duration",
    AttemptSpectate = "host_attempt_spectate",
    LeaveSession = "host_leave_session",
    GenerateCustomGame = "host_generate_custom_game",
    GenerateGamePreview = "host_generate_game_preview",
    PlayAgain = "host_play_again"
}

export type HostSocketCallback = {
    [HostSocket.GenerateCustomGame]: (success: boolean) => any;
}

export enum HostServerSocket {
    UpdateLeaderboardPlayers = "host_server_update_leaderboard_players",
    UpdateLeaderboardStats = "host_server_update_leaderboard_stats",
    UpdateGameSettingsPreset = "host_server_update_game_settings_preset",
    UpdateClueYearRange = "host_server_update_clue_year_range",
    UpdateGamePreview = "host_server_update_game_preview",
    UpdateReadingCategoryIndex = "host_server_update_reading_category_index",
    UpdateVoiceType = "host_server_update_voice_type",
    UpdateVoiceSpeed = "host_server_update_voice_speed",
    PlayAudio = "host_server_play_audio",
    PlayVoice = "host_server_play_voice",
    ShowAnnouncement = "host_server_show_announcement",
    HideAnnouncement = "host_server_hide_announcement",
    UpdateNumSubmittedResponders = "host_server_update_num_submitted_responders",
    UpdatePlayerResponses = "host_server_update_player_responses",
    UpdateSignatureStroke = "host_server_update_signature_stroke",
    RevealClueDecision = "host_server_reveal_clue_decision"
}

export enum PlayerSocket {
    Connect = "player_connect",
    LeaveSession = "player_leave_session",
    UpdateSignature = "player_update_signature",
    UpdateSignatureStroke = "player_update_signature_stroke",
    GenerateGamePreview = "player_generate_game_preview",
    StartGame = "player_start_game",
    SelectClue = "player_select_clue",
    Buzz = "player_buzz",
    UpdateResponse = "player_update_response",
    SubmitResponse = "player_submit_response",
    VoteToReverseDecision = "player_vote_to_reverse_decision",
    ResponseWindowArrived = "player_response_window_arrived"
}

export type PlayerSocketCallback = {
    [PlayerSocket.Connect]: (resetSessionName: boolean, resetPlayerName: boolean) => any;
}

export class ServerSocketMessage {
    message: string;
    isError: boolean;

    constructor(message: string, isError?: boolean) {
        this.message = message;
        this.isError = isError || false;
    }
}

export enum CheatSocket {
    AddMoney = "cheat_add_money",
    SubtractMoney = "cheat_subtract_money",
    SkipToEndOfRound1 = "cheat_skip_to_end_of_round_1",
    SkipToRound2 = "cheat_skip_to_round_2",
    SkipToEndOfRound2 = "cheat_skip_to_end_of_round_2",
    SkipToRound3 = "cheat_skip_to_round_3",
    SkipToGameOver = "cheat_skip_to_game_over",
    StartWagerClue = "cheat_start_wager_clue",
    SkipTimeout = "cheat_skip_timeout"
}

export interface Feedback {
    message: string
}