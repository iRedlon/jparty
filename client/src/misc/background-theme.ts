
import { LocalStorageKey } from "./ui-constants";

export const BACKGROUND_THEME_CHANGE_EVENT = "backgroundThemeChange";

export enum BackgroundTheme {
    Kaleidoscope = "kaleidoscope",
    Blue = "blue",
    Red = "red",
    Green = "green",
    Holiday = "holiday"
}

export const BACKGROUND_THEME_DISPLAY_NAMES: Record<BackgroundTheme, string> = {
    [BackgroundTheme.Kaleidoscope]: "Rainbow",
    [BackgroundTheme.Blue]: "Blue",
    [BackgroundTheme.Red]: "Red",
    [BackgroundTheme.Green]: "Green",
    [BackgroundTheme.Holiday]: "Holiday"
}

interface BackgroundThemeColors {
    backgroundColor: string,
    accentColor: string
}

export const BACKGROUND_THEME_COLORS: Record<BackgroundTheme, BackgroundThemeColors> = {
    [BackgroundTheme.Kaleidoscope]: { backgroundColor: "#46178f", accentColor: "#ffffff" },
    [BackgroundTheme.Blue]: { backgroundColor: "#0d47a1", accentColor: "#00008b" },
    [BackgroundTheme.Red]: { backgroundColor: "#9d1818", accentColor: "#5c0000" },
    [BackgroundTheme.Green]: { backgroundColor: "#1b5e20", accentColor: "#003300" },
    [BackgroundTheme.Holiday]: { backgroundColor: "#9d1818", accentColor: "#ffffff" }
}

export const BACKGROUND_THEME_SWATCHES: Record<BackgroundTheme, string> = {
    [BackgroundTheme.Kaleidoscope]: "linear-gradient(135deg, #8a5ab9 0%, #ff4a55 25%, #ffa70b 50%, #5faf3d 75%, #3a9ddd 100%)",
    [BackgroundTheme.Blue]: "#0d47a1",
    [BackgroundTheme.Red]: "#9d1818",
    [BackgroundTheme.Green]: "#1b5e20",
    [BackgroundTheme.Holiday]: "linear-gradient(135deg, #9d1818 50%, #1b5e20 50%)"
}

function getDefaultBackgroundTheme(): BackgroundTheme {
    const now = new Date();
    const month = now.getMonth();
    const isHolidaySeason = month === 11 || (month === 0 && now.getDate() <= 2);

    return isHolidaySeason ? BackgroundTheme.Holiday : BackgroundTheme.Kaleidoscope;
}

export function getBackgroundTheme(): BackgroundTheme {
    const storedTheme = localStorage[LocalStorageKey.BackgroundTheme];

    if (Object.values(BackgroundTheme).includes(storedTheme)) {
        return storedTheme as BackgroundTheme;
    }

    return getDefaultBackgroundTheme();
}

export function updateBackgroundTheme(theme: BackgroundTheme) {
    localStorage[LocalStorageKey.BackgroundTheme] = theme;
    window.dispatchEvent(new Event(BACKGROUND_THEME_CHANGE_EVENT));
}

export function getBackgroundParticlesEnabled(): boolean {
    return localStorage[LocalStorageKey.BackgroundParticles] === "true";
}

export function updateBackgroundParticlesEnabled(enabled: boolean) {
    localStorage[LocalStorageKey.BackgroundParticles] = enabled ? "true" : "false";
    window.dispatchEvent(new Event(BACKGROUND_THEME_CHANGE_EVENT));
}
