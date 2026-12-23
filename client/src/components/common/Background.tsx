
import type { ISourceOptions } from "@tsparticles/engine";
import Particles, { ParticlesProvider } from "@tsparticles/react";
import { loadSlim } from "@tsparticles/slim";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";

import {
    BACKGROUND_THEME_CHANGE_EVENT, BACKGROUND_THEME_COLORS, BackgroundTheme, getBackgroundParticlesEnabled, getBackgroundTheme
} from "../../misc/background-theme";

// how often the browser's own UI is matched to the animated background
const BROWSER_COLOR_UPDATE_MS = 100;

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

            // the browser color can't be animated with css
            const interval = setInterval(updateBrowserColor, BROWSER_COLOR_UPDATE_MS);
            return () => clearInterval(interval);
        }

        root.classList.remove("kaleidoscope-canvas");
        root.style.backgroundColor = BACKGROUND_THEME_COLORS[theme].backgroundColor;
        updateBrowserColor();
    }, [theme]);

    const themeColors = BACKGROUND_THEME_COLORS[theme];

    // the particles restart whenever these change
    const particlesOptions = useMemo<ISourceOptions>(() => ({
        fpsLimit: 120,
        particles: {
            number: {
                value: 16,
                density: {
                    enable: true,
                    width: 1920,
                    height: 1080
                }
            },
            paint: {
                fill: {
                    enable: true,
                    color: {
                        value: themeColors.accentColor,
                    }
                }
            },
            shape: {
                type: "square",
            },
            move: {
                direction: "none",
                enable: true,
                outModes: {
                    default: "out",
                },
                speed: 2,
                straight: false
            },
            size: {
                value: {
                    min: 150,
                    max: 200,
                },
                animation: {
                    startValue: "random",
                    enable: true,
                    speed: 20
                }
            },
            opacity: {
                value: {
                    min: 0.3,
                    max: 0.5,
                },
                animation: {
                    startValue: "random",
                    enable: true,
                    speed: 0.2
                }
            }
        },
        detectRetina: true
    }), [themeColors]);

    return (
        <div className={"background"}>
            {!isKaleidoscope && particlesEnabled && <ParticlesProvider init={loadSlim}>
                <Particles key={theme} id={"tsparticles"} options={particlesOptions} />
            </ParticlesProvider>}
        </div>
    )
};
