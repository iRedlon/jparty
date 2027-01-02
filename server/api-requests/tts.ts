
import dotenv from "dotenv";
import type { Request, Response } from "express";
import { getModernVoice, TOSSUP_REVEAL_CLUE_DECISION_VOICE_LINES, VoiceLineType, VoiceType } from "jparty-shared";

import { LogCategory, logError } from "../misc/log.js";
import { formatSpokenVoiceLine } from "../misc/text-utils.js";
import type { Session } from "../session/session.js";
import { getSession } from "../session/session-utils.js";

dotenv.config({ quiet: true });

const TTS_URL = "https://texttospeech.googleapis.com/v1/text:synthesize";
const TTS_TIMEOUT_MS = 10000;

export function canUseModernVoice(voiceType: VoiceType) {
    return !!process.env.GOOGLE_TTS_API_KEY && !!getModernVoice(voiceType);
}

async function requestVoiceAudio(voiceType: VoiceType, voiceLine: string) {
    const response = await fetch(TTS_URL, {
        method: "POST",
        signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
        headers: {
            "x-goog-api-key": process.env.GOOGLE_TTS_API_KEY || "",
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            input: { text: voiceLine },
            voice: { languageCode: "en-US", name: `en-US-Chirp3-HD-${getModernVoice(voiceType)?.name}` },
            audioConfig: { audioEncoding: "MP3" }
        })
    });

    if (!response.ok) {
        throw new Error(`failed to fetch TTS audio: ${await response.text()}`);
    }

    const { audioContent } = await response.json() as { audioContent: string };
    return Buffer.from(audioContent, "base64");
}

// everyone is waiting on these the moment a response is judged, and they're the same in every game, so we only ever need to load them once per voice
const COMMON_VOICE_LINES = Object.values(TOSSUP_REVEAL_CLUE_DECISION_VOICE_LINES).flat()
    .filter(voiceLine => !voiceLine.includes("{")) // skip anything with a voice line variable
    .map(voiceLine => formatSpokenVoiceLine(voiceLine, VoiceLineType.RevealClueDecision));

const commonVoiceAudio = new Map<string, Promise<Buffer>>();

function getCommonVoiceAudio(voiceType: VoiceType, voiceLine: string) {
    const key = `${voiceType}:${voiceLine}`;

    let audio = commonVoiceAudio.get(key);
    if (!audio) {
        audio = requestVoiceAudio(voiceType, voiceLine);
        audio.catch(() => commonVoiceAudio.delete(key)); // try again next time
        commonVoiceAudio.set(key, audio);
    }

    return audio;
}

export interface PreloadedVoiceAudio {
    voiceType: VoiceType,
    voiceLine: string,
    audio: Promise<Buffer>
}

// load a voice line that's coming up, along with any common ones that this voice hasn't loaded yet
export function preloadVoiceAudio(session: Session, voiceLine: string) {
    const voiceType = session.voiceType;
    const preloadedVoiceAudio: PreloadedVoiceAudio = { voiceType, voiceLine, audio: requestVoiceAudio(voiceType, voiceLine) };
    session.preloadedVoiceAudio = preloadedVoiceAudio;

    preloadedVoiceAudio.audio.catch(e => {
        logError(LogCategory.Voice, "failed to preload voice line", e, session.name);

        // try again when it's time to speak it
        if (session.preloadedVoiceAudio === preloadedVoiceAudio) {
            session.preloadedVoiceAudio = undefined;
        }
    });

    COMMON_VOICE_LINES.forEach(commonVoiceLine => getCommonVoiceAudio(voiceType, commonVoiceLine));
}

function getVoiceAudio(session: Session, voiceType: VoiceType, voiceLine: string) {
    if (COMMON_VOICE_LINES.includes(voiceLine)) {
        return getCommonVoiceAudio(voiceType, voiceLine);
    }

    const preloaded = session.preloadedVoiceAudio;
    if (preloaded && (preloaded.voiceType === voiceType) && (preloaded.voiceLine === voiceLine)) {
        return preloaded.audio;
    }

    return requestVoiceAudio(voiceType, voiceLine);
}

export async function sendVoiceAudio(req: Request, res: Response) {
    const voiceType = req.query.voiceType as VoiceType;
    const voiceLine = (typeof req.query.voiceLine === "string") ? req.query.voiceLine : "";
    const sessionName = (typeof req.query.sessionName === "string") ? req.query.sessionName.toLowerCase() : "";

    // only send a voice line that this session is actually trying to speak right now
    const session = getSession(sessionName);
    if (!session || !voiceLine || (voiceLine !== session.currentVoiceLine) || !canUseModernVoice(voiceType)) {
        res.sendStatus(204);
        return;
    }

    try {
        res.type("audio/mpeg").send(await getVoiceAudio(session, voiceType, voiceLine));
    }
    catch (e) {
        logError(LogCategory.Voice, "failed to send voice audio", e, sessionName);
        res.sendStatus(502);
    }
}
