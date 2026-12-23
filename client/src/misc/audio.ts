
import { AudioType, DEFAULT_VOICE_SPEED, getVoiceDurationMs, HostSocket, VoiceType, VolumeType } from "jparty-shared";

import { socket } from "./socket";
import { LocalStorageKey } from "./ui-constants";

import GameMusic1MP3 from "../assets/game-music-1.mp3";
import GameMusic2MP3 from "../assets/game-music-2.mp3";
import GameMusic3MP3 from "../assets/game-music-3.mp3";
import LobbyMusicMP3 from "../assets/lobby-music.mp3";
import ThinkingMusicMP3 from "../assets/thinking-music.mp3";

import BuzzWindowTimeoutMP3 from "../assets/buzz-window-timeout.mp3";
import ApplauseMP3 from "../assets/applause.mp3";
import LongApplauseMP3 from "../assets/long-applause.mp3";
import BuzzMP3 from "../assets/buzz.mp3";
import ClueResponseSubmittedMP3 from "../assets/clue-response-submitted.mp3";
import WagerResponseSubmittedMP3 from "../assets/wager-response-submitted.mp3";
import CorrectDecisionMP3 from "../assets/correct-decision.mp3";
import ClueSelectedMP3 from "../assets/clue-selected.mp3";
import FoundWagerBonusMP3 from "../assets/found-wager-bonus.mp3";
import AllWagerCategoryRevealedMP3 from "../assets/all-wager-category-revealed.mp3";

// these are empty until initializeAudio is called. creating an audio element starts downloading it, and only hosts ever play any of this
const musicAudios: { [key in AudioType]?: HTMLAudioElement } = {};
const soundEffectAudios: { [key in AudioType]?: HTMLAudioElement } = {};

const GAME_MUSIC_ROTATION = [AudioType.GameMusic, AudioType.GameMusic2, AudioType.GameMusic3];
let currentGameMusicAudioType = GAME_MUSIC_ROTATION[0];

const MUSIC_FADE_IN_DURATION_MS = 800;
const MUSIC_FADE_OUT_DURATION_MS = 800;
const MUSIC_FADE_TICK_MS = 50;

const musicFadeLevels: { [key in AudioType]?: number } = {
    [AudioType.LobbyMusic]: 0,
    [AudioType.GameMusic]: 0,
    [AudioType.GameMusic2]: 0,
    [AudioType.GameMusic3]: 0,
    [AudioType.ThinkingMusic]: 0
};

let currentMusicAudioType: AudioType | undefined;
let musicFadeInterval: NodeJS.Timeout | undefined;

let pendingMusicAudioType: AudioType | undefined;

let musicPlaying = false;
const muteStateListeners = new Set<(muted: boolean) => void>();

let musicEndingAfterCurrentTrack = false;

export function setMusicEndingAfterCurrentTrack(ending: boolean) {
    musicEndingAfterCurrentTrack = ending;
}

const MUSIC_SILENCE_GRACE_MS = 500;
let musicSilenceTimeout: NodeJS.Timeout | undefined;

function isAnyMusicPlaying() {
    return Object.values(musicAudios).some((audio) => !!audio && !audio.paused);
}

function setMusicPlaying(playing: boolean) {
    if (playing === musicPlaying) {
        return;
    }

    musicPlaying = playing;
    muteStateListeners.forEach((listener) => listener(!musicPlaying));
}

function recomputeMusicPlaying() {
    if (isAnyMusicPlaying()) {
        if (musicSilenceTimeout) {
            clearTimeout(musicSilenceTimeout);
            musicSilenceTimeout = undefined;
        }

        setMusicPlaying(true);
        return;
    }

    if (musicEndingAfterCurrentTrack) {
        return;
    }

    // nothing's playing right now. wait out a short grace period before considering ourselves muted, so that
    // momentary silence between tracks doesn't briefly reveal the mute icon
    if (!musicPlaying || musicSilenceTimeout) {
        return;
    }

    musicSilenceTimeout = setTimeout(() => {
        musicSilenceTimeout = undefined;

        if (!isAnyMusicPlaying()) {
            setMusicPlaying(false);
        }
    }, MUSIC_SILENCE_GRACE_MS);
}

let isAudioInitialized = false;

// needs to be called before any audio can be played
export function initializeAudio() {
    if (isAudioInitialized) {
        return;
    }

    isAudioInitialized = true;

    Object.assign(musicAudios, {
        [AudioType.LobbyMusic]: new Audio(LobbyMusicMP3),
        [AudioType.GameMusic]: new Audio(GameMusic1MP3),
        [AudioType.GameMusic2]: new Audio(GameMusic2MP3),
        [AudioType.GameMusic3]: new Audio(GameMusic3MP3),
        [AudioType.ThinkingMusic]: new Audio(ThinkingMusicMP3)
    });

    Object.assign(soundEffectAudios, {
        [AudioType.BuzzWindowTimeout]: new Audio(BuzzWindowTimeoutMP3),
        [AudioType.Applause]: new Audio(ApplauseMP3),
        [AudioType.LongApplause]: new Audio(LongApplauseMP3),
        [AudioType.Buzz]: new Audio(BuzzMP3),
        [AudioType.ClueResponseSubmitted]: new Audio(ClueResponseSubmittedMP3),
        [AudioType.WagerResponseSubmitted]: new Audio(WagerResponseSubmittedMP3),
        [AudioType.CorrectDecision]: new Audio(CorrectDecisionMP3),
        //[AudioType.IncorrectDecision]: new Audio(IncorrectDecisionMP3),
        [AudioType.ClueSelected]: new Audio(ClueSelectedMP3),
        [AudioType.FoundWagerBonus]: new Audio(FoundWagerBonusMP3),
        [AudioType.AllWagerCategoryRevealed]: new Audio(AllWagerCategoryRevealedMP3)
    });

    for (const audio of Object.values(musicAudios)) {
        if (!audio) {
            continue;
        }

        audio.addEventListener("playing", recomputeMusicPlaying);
        audio.addEventListener("pause", recomputeMusicPlaying);
        audio.addEventListener("ended", recomputeMusicPlaying);
    }

    musicAudios[AudioType.ThinkingMusic]?.addEventListener("ended", () => {
        if (pendingMusicAudioType !== undefined) {
            const nextAudioType = pendingMusicAudioType;
            pendingMusicAudioType = undefined;
            playAudio(nextAudioType);
        }
    });

    GAME_MUSIC_ROTATION.forEach((audioType, rotationIndex) => {
        musicAudios[audioType]?.addEventListener("ended", () => {
            const nextAudioType = GAME_MUSIC_ROTATION[(rotationIndex + 1) % GAME_MUSIC_ROTATION.length];

            currentGameMusicAudioType = nextAudioType;

            if (currentMusicAudioType === audioType) {
                playAudio(nextAudioType);
            }
        });
    });

    // make sure all of our audios default to this client's current volume settings
    updateVolume(VolumeType.Master, getVolume(VolumeType.Master));
    updateVolume(VolumeType.Music, getVolume(VolumeType.Music));
    updateVolume(VolumeType.SoundEffects, getVolume(VolumeType.SoundEffects));
}

export function isAudioMuted() {
    return !musicPlaying;
}

export function subscribeToMuteState(listener: (muted: boolean) => void) {
    muteStateListeners.add(listener);
    listener(!musicPlaying);

    return () => {
        muteStateListeners.delete(listener);
    };
}

const NEUTRAL_VOLUME = 0.5;
const DEFAULT_VOLUME = NEUTRAL_VOLUME;

const baseVolumes: { [key in VolumeType]?: number } = {
    [VolumeType.Music]: 0.25,
    [VolumeType.SoundEffects]: 0.75,
    [VolumeType.Voice]: 0.75
};

// override per-track if a particular mp3 is unusually loud or quiet
const baseVolumeOverrides: { [key in AudioType]?: number } = {
    [AudioType.GameMusic]: 0.028125,
    [AudioType.GameMusic2]: 0.028125,
    [AudioType.GameMusic3]: 0.028125,
    [AudioType.ThinkingMusic]: 0.125,
    [AudioType.LongApplause]: 0.5,
    [AudioType.CorrectDecision]: 0.2,
    [AudioType.IncorrectDecision]: 0.2,
    [AudioType.AllWagerCategoryRevealed]: 0.4,
};

function getBaseVolume(audioType: AudioType) {
    const override = baseVolumeOverrides[audioType];
    if (override !== undefined) {
        return override;
    }

    if (musicAudios[audioType]) {
        return baseVolumes[VolumeType.Music] ?? 1;
    }

    if (soundEffectAudios[audioType]) {
        return baseVolumes[VolumeType.SoundEffects] ?? 1;
    }

    return 1;
}

let currentVoiceAudio: HTMLAudioElement | undefined;

export function getVolume(volumeType: VolumeType) {
    const volume = parseFloat(localStorage.getItem(volumeType) || `${DEFAULT_VOLUME}`);
    if (isNaN(volume)) {
        return DEFAULT_VOLUME;
    }

    return volume;
}

function getVolumeGain(volumeType: VolumeType) {
    return getVolume(volumeType) / NEUTRAL_VOLUME;
}

function clampVolume(volume: number) {
    return Math.max(0, Math.min(1, volume));
}

function getEffectiveVolume(volumeType: VolumeType, baseVolume: number) {
    return clampVolume(baseVolume * getVolumeGain(volumeType) * getVolumeGain(VolumeType.Master));
}

function applyVoiceVolume() {
    if (currentVoiceAudio) {
        currentVoiceAudio.volume = getEffectiveVolume(VolumeType.Voice, baseVolumes[VolumeType.Voice] ?? 1);
    }
}

function applyMusicVolume(audioType: AudioType) {
    const musicAudio = musicAudios[audioType];
    if (musicAudio) {
        musicAudio.volume = getEffectiveVolume(VolumeType.Music, getBaseVolume(audioType) * (musicFadeLevels[audioType] ?? 0));
    }
}

function tickMusicFade() {
    let anyStillFading = false;

    for (const audioTypeKey of Object.keys(musicAudios)) {
        const audioType = parseInt(audioTypeKey) as AudioType;
        const target = (audioType === currentMusicAudioType) ? 1 : 0;
        const level = musicFadeLevels[audioType] ?? 0;

        if (level === target) {
            continue;
        }

        const durationMs = (target > level) ? MUSIC_FADE_IN_DURATION_MS : MUSIC_FADE_OUT_DURATION_MS;
        const step = (durationMs > 0) ? (MUSIC_FADE_TICK_MS / durationMs) : 1;
        const newLevel = (target > level) ? Math.min(level + step, 1) : Math.max(level - step, 0);

        musicFadeLevels[audioType] = newLevel;
        applyMusicVolume(audioType);

        // this track is done fading out, so it can stop playing for real
        if (newLevel === 0) {
            musicAudios[audioType]?.pause();
        }

        if (newLevel !== target) {
            anyStillFading = true;
        }
    }

    if (!anyStillFading && musicFadeInterval) {
        clearInterval(musicFadeInterval);
        musicFadeInterval = undefined;
    }
}

export function updateVolume(volumeType: VolumeType, volume: number) {
    localStorage.setItem(volumeType, `${volume}`);

    for (const audioTypeKey of Object.keys(musicAudios)) {
        applyMusicVolume(parseInt(audioTypeKey) as AudioType);
    }

    for (const audioTypeKey of Object.keys(soundEffectAudios)) {
        const audioType = parseInt(audioTypeKey) as AudioType;
        const audio = soundEffectAudios[audioType];
        if (audio) {
            audio.volume = getEffectiveVolume(VolumeType.SoundEffects, getBaseVolume(audioType));
        }
    }

    applyVoiceVolume();
}

export function playAudio(audioType: AudioType) {
    if (audioType === AudioType.GameMusic) {
        audioType = currentGameMusicAudioType;
    }

    if (musicEndingAfterCurrentTrack && GAME_MUSIC_ROTATION.includes(audioType)) {
        return;
    }

    const musicAudio = musicAudios[audioType];
    if (musicAudio) {
        // don't interrupt thinking music
        const thinkingMusic = musicAudios[AudioType.ThinkingMusic];
        if ((audioType !== AudioType.ThinkingMusic) && thinkingMusic && !thinkingMusic.paused) {
            pendingMusicAudioType = audioType;
            return;
        }

        currentMusicAudioType = audioType;
        pendingMusicAudioType = undefined;

        if (musicAudio.paused || !musicAudio.currentTime) {
            applyMusicVolume(audioType);

            // game music tracks don't loop themselves; their "ended" listeners chain to the next track in the rotation
            musicAudio.loop = (audioType === AudioType.LobbyMusic);

            if (audioType === AudioType.ThinkingMusic) {
                musicAudio.currentTime = 0;
            }

            musicAudio.play().catch(() => recomputeMusicPlaying());
        }

        if (!musicFadeInterval) {
            musicFadeInterval = setInterval(tickMusicFade, MUSIC_FADE_TICK_MS);
        }

        return;
    }

    const soundEffectAudio = soundEffectAudios[audioType];
    if (soundEffectAudio) {
        // correct decision sound effect should take priority over any other that might be playing right now
        if (audioType === AudioType.CorrectDecision) {
            soundEffectAudios[AudioType.ClueResponseSubmitted]?.pause();
            soundEffectAudios[AudioType.WagerResponseSubmitted]?.pause();
        }

        soundEffectAudio.currentTime = 0;
        soundEffectAudio.play();
    }
}

// audio "stop" is done by pausing the audio. it'll always be restarted the next time it plays anyway
export function stopAudio(audioType: AudioType) {
    if (audioType === AudioType.GameMusic) {
        audioType = currentGameMusicAudioType;
    }

    const musicAudio = musicAudios[audioType];
    if (musicAudio) {
        if (currentMusicAudioType === audioType) {
            currentMusicAudioType = undefined;
        }

        musicFadeLevels[audioType] = 0;
        musicAudio.pause();
    }

    soundEffectAudios[audioType]?.pause();
}

const FEMININE_VOICE_NAME_HINTS = [
    "female", "zira", "hazel", "susan", "heera", "catherine", "samantha", "victoria", "karen", "moira", "tessa",
    "fiona", "kate", "serena", "allison", "ava", "nicky", "zoe", "aria", "jenny", "michelle", "libby", "sonia",
    "natasha", "clara", "emma", "olivia", "amber", "ashley", "elizabeth", "emily", "jane", "molly", "sara",
    "stephanie", "salli", "joanna", "kendra", "kimberly", "ivy", "anna", "flo", "sandy", "shelley", "martha"
];

const MASCULINE_VOICE_NAME_HINTS = [
    "male", "david", "mark", "george", "james", "richard", "ravi", "sean", "alex", "daniel", "fred", "aaron",
    "arthur", "gordon", "rishi", "oliver", "liam", "ryan", "guy", "christopher", "eric", "brandon", "jacob",
    "roger", "steffan", "thomas", "william", "matthew", "grandpa", "reed", "eddy"
];

export interface ClassicVoiceGroups {
    masculine: SpeechSynthesisVoice[];
    feminine: SpeechSynthesisVoice[];
}

export function getSpeechSynthesisVoices(): SpeechSynthesisVoice[] {
    if (!window.speechSynthesis) {
        return [];
    }

    try {
        return window.speechSynthesis.getVoices() || [];
    }
    catch (e) {
        return [];
    }
}

export function getAvailableClassicVoices(): ClassicVoiceGroups {
    const groups: ClassicVoiceGroups = { masculine: [], feminine: [] };

    const seenVoiceURIs = new Set<string>();

    for (const voice of getSpeechSynthesisVoices()) {
        if (!voice.lang.toLowerCase().startsWith("en") || seenVoiceURIs.has(voice.voiceURI)) {
            continue;
        }

        seenVoiceURIs.add(voice.voiceURI);

        const name = voice.name.toLowerCase();

        // check feminine hints first: "female" contains "male"
        if (FEMININE_VOICE_NAME_HINTS.some(hint => name.includes(hint))) {
            groups.feminine.push(voice);
        }
        else if (MASCULINE_VOICE_NAME_HINTS.some(hint => name.includes(hint))) {
            groups.masculine.push(voice);
        }
    }

    for (const group of [groups.masculine, groups.feminine]) {
        group.sort((a: SpeechSynthesisVoice, b: SpeechSynthesisVoice) => a.name.localeCompare(b.name));
    }

    return groups;
}

export function getClassicVoiceOverrideURI(): string {
    return localStorage[LocalStorageKey.ClassicVoiceURI] || "";
}

export function updateClassicVoiceOverrideURI(voiceURI: string) {
    if (voiceURI) {
        localStorage[LocalStorageKey.ClassicVoiceURI] = voiceURI;
    }
    else {
        localStorage.removeItem(LocalStorageKey.ClassicVoiceURI);
    }
}

// these Google voices will only be available while using Chrome. use them if we possibly can, the alternative default will be whatever
// is built in to this client's device
const PREFERRED_CLASSIC_VOICE_URIS: { [key in VoiceType]?: string } = {
    [VoiceType.ClassicMasculine]: "Google UK English Male",
    [VoiceType.ClassicFeminine]: "Google UK English Female"
};

export function getAutomaticClassicVoice(voiceType: VoiceType) {
    const voiceGroups = getAvailableClassicVoices();
    const voiceGroup = (voiceType === VoiceType.ClassicFeminine) ? voiceGroups.feminine : voiceGroups.masculine;
    const preferredVoiceURI = PREFERRED_CLASSIC_VOICE_URIS[voiceType];

    return voiceGroup.find(voice => voice.voiceURI === preferredVoiceURI) || voiceGroup[0];
}

function getSpeechSynthesisVoice(voiceType: VoiceType) {
    const voices = getSpeechSynthesisVoices();
    if (!voices.length) {
        return;
    }

    const overrideURI = getClassicVoiceOverrideURI();
    if (overrideURI) {
        const overrideVoice = voices.find(voice => voice.voiceURI === overrideURI);
        if (overrideVoice) {
            return overrideVoice;
        }
    }

    return getAutomaticClassicVoice(voiceType) || voices[0];
}

// browsers don't always manage to speak right after their last utterance was cancelled, so leave a small gap
const SPEECH_SYNTHESIS_START_DELAY_MS = 250;

// if the modern voice hasn't started talking by now, use the built-in voice instead of leaving everyone in silence
const MODERN_VOICE_START_DEADLINE_MS = 3000;

let speechSynthesisStartTimeout: NodeJS.Timeout | undefined;
let modernVoiceDeadlineTimeout: NodeJS.Timeout | undefined;
let utteranceRetryTimeout: NodeJS.Timeout | undefined;

// this changes whenever a voice line is started or stopped, so that an old voice line can tell that it's been replaced
let currentVoiceID = 0;

// the game waits for voice lines to finish, so its timers need to begin when we actually start speaking
function emitVoiceStarted(voiceLine: string, voiceSpeed: number) {
    socket.emit(HostSocket.UpdateVoiceDuration, voiceLine, getVoiceDurationMs(voiceLine) / voiceSpeed / 1000);
}

function emitVoiceFinished(voiceLine: string) {
    socket.emit(HostSocket.UpdateVoiceDuration, voiceLine, 0);
}

// roughly how fast people read
const SILENT_READING_BASE_MS = 1000;
const SILENT_READING_MS_PER_CHARACTER = 65;

// this voice line can't be spoken. the server would normally allow plenty of time for a voice to load and speak it, but nobody should have to sit
// through that in silence. only wait for long enough to let everyone read it themselves
function emitVoiceUnavailable(voiceLine: string) {
    const readingDurationMs = SILENT_READING_BASE_MS + (voiceLine.length * SILENT_READING_MS_PER_CHARACTER);
    socket.emit(HostSocket.UpdateVoiceDuration, voiceLine, readingDurationMs / 1000);
}

function stopVoiceInProgress() {
    currentVoiceID++;
    clearTimeout(modernVoiceDeadlineTimeout);
    clearTimeout(utteranceRetryTimeout);

    if (speechSynthesisStartTimeout) {
        clearTimeout(speechSynthesisStartTimeout);
        speechSynthesisStartTimeout = undefined;
    }

    if (currentVoiceAudio) {
        // detach the handlers before pausing so that interrupting a stream doesn't trigger the fallback voice
        currentVoiceAudio.onended = null;
        currentVoiceAudio.onerror = null;
        currentVoiceAudio.onplaying = null;
        currentVoiceAudio.pause();
        currentVoiceAudio = undefined;
    }

    window.speechSynthesis?.cancel();
}

const modernVoiceAudio = new Audio();
let modernVoiceAudioUnlocked = false;

// a tiny silent wav
const SILENT_AUDIO_DATA_URI = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

export function unlockVoiceAudio() {
    if (modernVoiceAudioUnlocked) {
        return;
    }

    modernVoiceAudioUnlocked = true;

    if (!modernVoiceAudio.paused) {
        return;
    }

    modernVoiceAudio.src = SILENT_AUDIO_DATA_URI;
    modernVoiceAudio.play().catch(() => {});
}

export function playOpenAIVoice(voiceType: VoiceType, voiceLine: string, voiceSpeed: number = DEFAULT_VOICE_SPEED) {
    stopVoiceInProgress();

    const audio = modernVoiceAudio;
    const voiceID = currentVoiceID;

    const fallBackToBuiltInVoice = () => {
        // interrupting a voice line that's still loading counts as a playback failure. that's not a reason to talk over the line that replaced it
        if (voiceID !== currentVoiceID) {
            return;
        }

        // we've already waited long enough, so start right away
        playSpeechSynthesisVoice(voiceType, voiceLine, voiceSpeed, 0);
    }

    audio.onplaying = () => {
        clearTimeout(modernVoiceDeadlineTimeout);
        emitVoiceStarted(voiceLine, voiceSpeed);
    }

    audio.onended = () => {
        emitVoiceFinished(voiceLine);
    }

    // the API stream failed for some reason... fall back to the browser's built-in voice
    audio.onerror = fallBackToBuiltInVoice;

    // stream the audio straight from the server so playback can begin before the whole file is ready
    const sessionName = localStorage[LocalStorageKey.SessionName] || "";
    audio.src = `/api/voice?sessionName=${encodeURIComponent(sessionName)}&voiceType=${voiceType}&voiceLine=${encodeURIComponent(voiceLine)}`;
    audio.defaultPlaybackRate = voiceSpeed;
    audio.playbackRate = voiceSpeed;

    currentVoiceAudio = audio;

    applyVoiceVolume();

    // if playback was blocked for some reason: fall back to the built-in voice
    audio.play().catch(fallBackToBuiltInVoice);
    modernVoiceDeadlineTimeout = setTimeout(fallBackToBuiltInVoice, MODERN_VOICE_START_DEADLINE_MS);
}

const MAX_UTTERANCE_RETRIES = 3;

// voices that aren't built into this device need to be loaded over the network, so they take longer to start speaking
const LOCAL_UTTERANCE_RETRY_DELAY_MS = 500;
const NETWORK_UTTERANCE_RETRY_DELAY_MS = 1500;

export function playSpeechSynthesisVoice(voiceType: VoiceType, voiceLine: string, voiceSpeed: number = DEFAULT_VOICE_SPEED, startDelayMs: number = SPEECH_SYNTHESIS_START_DELAY_MS) {
    stopVoiceInProgress();
    speechSynthesisStartTimeout = setTimeout(() => playSpeechSynthesisVoiceInternal(voiceType, voiceLine, voiceSpeed), startDelayMs);
}

function playSpeechSynthesisVoiceInternal(voiceType: VoiceType, voiceLine: string, voiceSpeed: number, retryCount: number = 0) {
    // this also makes sure that a failed attempt can't start speaking later on
    stopVoiceInProgress();

    const voiceID = currentVoiceID;
    const voice = getSpeechSynthesisVoice(voiceType);

    if (!voice || (retryCount >= MAX_UTTERANCE_RETRIES)) {
        emitVoiceUnavailable(voiceLine);
        return;
    }

    const utterance = new SpeechSynthesisUtterance(voiceLine);

    utterance.volume = getEffectiveVolume(VolumeType.Voice, baseVolumes[VolumeType.Voice] ?? 1);
    utterance.voice = voice;
    utterance.rate = voiceSpeed;

    let started = false;

    // a cancelled utterance might still send us events. they have nothing to do with whatever replaced it
    utterance.onstart = () => {
        if (voiceID !== currentVoiceID) {
            return;
        }

        started = true;
        clearTimeout(utteranceRetryTimeout);
        emitVoiceStarted(voiceLine, voiceSpeed);
    }
    utterance.onend = () => {
        // this utterance has ended so our new duration should be... nothing cause we're done!
        if (voiceID === currentVoiceID) {
            clearTimeout(utteranceRetryTimeout);
            emitVoiceFinished(voiceLine);
        }
    }
    utterance.onerror = (e) => {
        if (voiceID !== currentVoiceID) {
            return;
        }

        console.log(e);

        // if this failed before it even started, it's about to be retried
        if (started) {
            emitVoiceFinished(voiceLine);
        }
    }

    // utterances randomly fail to start once in a while... not much I can do about an external API so just manually solving this
    // by recursing in order to retry the failed voice line
    utteranceRetryTimeout = setTimeout(() => {
        playSpeechSynthesisVoiceInternal(voiceType, voiceLine, voiceSpeed, retryCount + 1);
    }, voice.localService ? LOCAL_UTTERANCE_RETRY_DELAY_MS : NETWORK_UTTERANCE_RETRY_DELAY_MS);

    window.speechSynthesis.speak(utterance);
}