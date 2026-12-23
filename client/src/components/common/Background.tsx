
import { ComponentType, lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { isMobile } from "react-device-detect";

import {
    BACKGROUND_THEME_CHANGE_EVENT, BACKGROUND_THEME_COLORS, BackgroundTheme, getBackgroundParticlesEnabled, getBackgroundTheme
} from "../../misc/background-theme";

// particles are turned off by default, so don't download them unless they're needed. they're only decoration, so the game can go on without them if that fails
const BackgroundParticles = lazy<ComponentType<{ theme: BackgroundTheme }>>(() => import("./BackgroundParticles").catch(() => ({ default: () => null })));

// how often the browser's own UI is matched to the animated background
const BROWSER_COLOR_UPDATE_MS = 250;

// matches the browser's own UI (i.e. the status bar on phones) to whatever color the page currently is
function updateBrowserColor() {
    const backgroundColor = getComputedStyle(document.documentElement).backgroundColor;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", backgroundColor);
}

export default function Background() {
    const [theme, setTheme] = useState(getBackgroundTheme());
    const [particlesEnabled, setParticlesEnabled] = useState(getBackgroundParticlesEnabled());

    const isKaleidoscope = theme === BackgroundTheme.Kaleidoscope;

    useEffect(() => {
        const handleThemeChange = () => {
            setTheme(getBackgroundTheme());
            setParticlesEnabled(getBackgroundParticlesEnabled());
        };

        window.addEventListener(BACKGROUND_THEME_CHANGE_EVENT, handleThemeChange);

        return () => window.removeEventListener(BACKGROUND_THEME_CHANGE_EVENT, handleThemeChange);
    }, []);

    // the root element is the only thing that paints the background color. phone browsers extend it behind their own UI, so if anything
    // else painted its own copy of the color, there could be a visible seam between the two
    useLayoutEffect(() => {
        const root = document.documentElement;

        if (theme === BackgroundTheme.Kaleidoscope) {
            root.style.backgroundColor = "";
            root.classList.add("kaleidoscope-canvas");
            updateBrowserColor();

            // only phones color their own UI to match the page
            if (!isMobile) {
                return;
            }

            // the browser color can't be animated with css
            const interval = setInterval(updateBrowserColor, BROWSER_COLOR_UPDATE_MS);
            return () => clearInterval(interval);
        }

        root.classList.remove("kaleidoscope-canvas");
        root.style.backgroundColor = BACKGROUND_THEME_COLORS[theme].backgroundColor;
        updateBrowserColor();
    }, [theme]);

    return (
        <div className={"background"}>
            {!isKaleidoscope && particlesEnabled && <Suspense fallback={null}>
                <BackgroundParticles theme={theme} />
            </Suspense>}
        </div>
    )
};
