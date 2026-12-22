
import dotenv from "dotenv";
import type { Request, Response } from "express";
import { VoiceType } from "jparty-shared";
import { pipeline, Readable } from "stream";

import { debugLog, formatDebugLog, LogCategory, LogVerbosity } from "../misc/log.js";
import { getSession } from "../session/session-utils.js";

dotenv.config();

if (process.env.USE_OPENAI_TTS && !process.env.OPENAI_SECRET_KEY) {
    throw new Error(formatDebugLog("USE_OPENAI_TTS is enabled without an OPENAI_SECRET_KEY"));
}

const TTS_MODEL = "tts-1";

export function shouldStreamVoiceAudio(voiceType: VoiceType) {
    if (!process.env.USE_OPENAI_TTS) {
        return false;
    }

    return (voiceType === VoiceType.ModernMasculine) || (voiceType === VoiceType.ModernFeminine);
}

// the client gives up on us after a few seconds of silence, so there's no point in trying for any longer than that
const STREAM_CONNECT_TIMEOUT_MS = 3000;
const PRELOAD_TIMEOUT_MS = 20000;
const NUM_PARALLEL_PRELOADS = 3;

// roughly 100KB each
const MAX_PRELOADED_VOICE_LINES = 200;

// maps are ordered, so the first entry is always the one that has gone the longest without being used
const preloadedVoiceAudio = new Map<string, Promise<Buffer>>();

function getPreloadKey(voiceType: VoiceType, voiceLine: string) {
    return `${voiceType}:${voiceLine}`;
}

async function requestVoiceAudio(voiceType: VoiceType, voiceLine: string, signal: AbortSignal) {
    const response = await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        signal: signal,
        headers: {
            "Authorization": `Bearer ${process.env.OPENAI_SECRET_KEY}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            model: TTS_MODEL,
            voice: (voiceType === VoiceType.ModernFeminine) ? "nova" : "echo",
            input: voiceLine,
            response_format: "mp3"
        })
    });

    if (!response.ok || !response.body) {
        const errorText = response.body ? await response.text() : "no response body";
        throw new Error(formatDebugLog(`failed to fetch TTS audio: ${errorText}`));
    }

    return response;
}

async function preloadVoiceLine(voiceType: VoiceType, voiceLine: string) {
    const key = getPreloadKey(voiceType, voiceLine);
    if (preloadedVoiceAudio.has(key)) {
        return;
    }

    const audioPromise = requestVoiceAudio(voiceType, voiceLine, AbortSignal.timeout(PRELOAD_TIMEOUT_MS))
        .then(async (response) => Buffer.from(await response.arrayBuffer()));

    preloadedVoiceAudio.set(key, audioPromise);

    if (preloadedVoiceAudio.size > MAX_PRELOADED_VOICE_LINES) {
        preloadedVoiceAudio.delete(preloadedVoiceAudio.keys().next().value!);
    }

    try {
        await audioPromise;
    }
    catch (e) {
        preloadedVoiceAudio.delete(key);
        throw e;
    }
}

// generate audio for voice lines that we know are coming up, so that they can start playing without any delay
// these are requested a few at a time, in the order that they're expected to be needed
export async function preloadVoiceAudio(voiceType: VoiceType, voiceLines: string[]) {
    const remainingVoiceLines = voiceLines.values();

    // this stops at the first failure so that we don't pile onto a service that's already struggling. anything we miss will be streamed when it's time to speak it
    const preloadRemaining = async () => {
        for (const voiceLine of remainingVoiceLines) {
            await preloadVoiceLine(voiceType, voiceLine);
        }
    }

    try {
        await Promise.all(Array.from({ length: NUM_PARALLEL_PRELOADS }, preloadRemaining));
    }
    catch (e) {
        debugLog(LogCategory.Voice, `failed to preload voice lines: ${e}`, LogVerbosity.Normal);
    }
}

async function getPreloadedVoiceAudio(voiceType: VoiceType, voiceLine: string) {
    const key = getPreloadKey(voiceType, voiceLine);
    const audioPromise = preloadedVoiceAudio.get(key);
    if (!audioPromise) {
        return;
    }

    // move this to the back of the line to be removed
    preloadedVoiceAudio.delete(key);
    preloadedVoiceAudio.set(key, audioPromise);

    return audioPromise.catch(() => undefined);
}

// send the client its audio right away if it was preloaded. otherwise, stream it straight from OpenAI so playback can begin before the whole file is generated
export async function streamVoiceAudio(req: Request, res: Response) {
    const voiceType = req.query.voiceType as VoiceType;
    const voiceLine = (typeof req.query.voiceLine === "string") ? req.query.voiceLine : "";
    const sessionName = (typeof req.query.sessionName === "string") ? req.query.sessionName.toLowerCase() : "";

    // only stream a voice line that this session is actually trying to speak right now
    const session = getSession(sessionName);
    if (!session || !voiceLine || (voiceLine !== session.currentVoiceLine) || !shouldStreamVoiceAudio(voiceType)) {
        res.sendStatus(204);
        return;
    }

    try {
        const preloadedAudio = await getPreloadedVoiceAudio(voiceType, voiceLine);
        if (preloadedAudio) {
            res.type("audio/mpeg").send(preloadedAudio);
            return;
        }

        const abortController = new AbortController();
        const connectTimeout = setTimeout(() => abortController.abort(), STREAM_CONNECT_TIMEOUT_MS);
        const response = await requestVoiceAudio(voiceType, voiceLine, abortController.signal);
        clearTimeout(connectTimeout);

        res.setHeader("Content-Type", "audio/mpeg");

        pipeline(Readable.fromWeb(response.body as any), res, (e) => {
            if (e) {
                debugLog(LogCategory.Voice, `TTS audio stream ended early: ${e.message}`, LogVerbosity.Normal);
            }
        });
    }
    catch (e) {
        console.error(e);
        res.sendStatus(502);
    }
}
