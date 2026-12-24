
import { ComponentType, lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { isMobile } from "react-device-detect";

import {
    BACKGROUND_THEME_CHANGE_EVENT, BACKGROUND_THEME_COLORS, BackgroundTheme, getBackgroundParticlesEnabled, getBackgroundTheme
} from "../../misc/background-theme";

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

    // the holiday theme always has its snow, and the kaleidoscope theme never has particles
    const isHoliday = theme === BackgroundTheme.Holiday;
    const showParticles = isHoliday || (theme !== BackgroundTheme.Kaleidoscope && particlesEnabled);

    useEffect(() => {
        const handleThemeChange = () => {
            setTheme(getBackgroundTheme());
            setParticlesEnabled(getBackgroundParticlesEnabled());
        };

        window.addEventListener(BACKGROUND_THEME_CHANGE_EVENT, handleThemeChange);

        return () => window.removeEventListener(BACKGROUND_THEME_CHANGE_EVENT, handleThemeChange);
    }, []);

    useLayoutEffect(() => {
        const root = document.documentElement;

        if (theme === BackgroundTheme.Kaleidoscope) {
            root.style.backgroundColor = "";
            root.classList.add("kaleidoscope-canvas");
            updateBrowserColor();

            if (!isMobile) {
                return;
            }

            const interval = setInterval(updateBrowserColor, BROWSER_COLOR_UPDATE_MS);
            return () => clearInterval(interval);
        }

        root.classList.remove("kaleidoscope-canvas");
        root.style.backgroundColor = BACKGROUND_THEME_COLORS[theme].backgroundColor;
        updateBrowserColor();
    }, [theme]);

    return (
        <div className={isHoliday ? "background holiday-background" : "background"}>
            {showParticles && <Suspense fallback={null}>
                <BackgroundParticles theme={theme} />
            </Suspense>}
        </div>
    )
};
