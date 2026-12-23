import type { ISourceOptions } from "@tsparticles/engine";
import Particles, { ParticlesProvider } from "@tsparticles/react";
import { loadSlim } from "@tsparticles/slim";
import { useMemo } from "react";

import { BACKGROUND_THEME_COLORS, BackgroundTheme } from "../../misc/background-theme";

interface BackgroundParticlesProps {
    theme: BackgroundTheme
}

export default function BackgroundParticles({ theme }: BackgroundParticlesProps) {
    const themeColors = BACKGROUND_THEME_COLORS[theme];

    // the particles restart whenever these change
    const particlesOptions = useMemo<ISourceOptions>(() => ({
        // these move slowly, so there's nothing to gain from a higher frame rate
        fpsLimit: 60,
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
        // they're also just big squares. drawing them at the full resolution of a high density screen takes 4x the work and looks the same
        detectRetina: false
    }), [themeColors]);

    return (
        <ParticlesProvider init={loadSlim}>
            <Particles key={theme} id={"tsparticles"} options={particlesOptions} />
        </ParticlesProvider>
    );
}
