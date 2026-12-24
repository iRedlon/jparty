import type { ISourceOptions } from "@tsparticles/engine";
import Particles, { ParticlesProvider } from "@tsparticles/react";
import { loadSlim } from "@tsparticles/slim";
import { useMemo } from "react";

import { BACKGROUND_THEME_COLORS, BackgroundTheme } from "../../misc/background-theme";

interface BackgroundParticlesProps {
    theme: BackgroundTheme
}

const SNOW_OPTIONS: ISourceOptions = {
    fpsLimit: 60,
    particles: {
        number: {
            value: 120,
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
                    value: BACKGROUND_THEME_COLORS[BackgroundTheme.Holiday].accentColor,
                }
            }
        },
        shape: {
            type: "circle",
        },
        move: {
            direction: "bottom",
            enable: true,
            outModes: {
                default: "out",
            },
            speed: {
                min: 0.5,
                max: 1.5,
            },
            straight: false
        },
        size: {
            value: {
                min: 1.5,
                max: 4,
            }
        },
        opacity: {
            value: {
                min: 0.3,
                max: 0.8,
            }
        }
    },
    detectRetina: false
};

export default function BackgroundParticles({ theme }: BackgroundParticlesProps) {
    const themeColors = BACKGROUND_THEME_COLORS[theme];

    const particlesOptions = useMemo<ISourceOptions>(() => ({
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
        detectRetina: false
    }), [themeColors]);

    return (
        <ParticlesProvider init={loadSlim}>
            <Particles key={theme} id={"tsparticles"} options={theme === BackgroundTheme.Holiday ? SNOW_OPTIONS : particlesOptions} />
        </ParticlesProvider>
    );
}
