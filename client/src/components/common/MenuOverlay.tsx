
import { ModalOverlay } from "@chakra-ui/react";
import { useEffect, useState } from "react";
import { isMobile } from "react-device-detect";

import { BACKGROUND_THEME_CHANGE_EVENT, getBackgroundTheme } from "../../misc/background-theme";

const OVERLAY_REFRESH_DURATION_MS = 100;

export default function MenuOverlay() {
    const [isRefreshing, setIsRefreshing] = useState(false);

    useEffect(() => {
        if (!isMobile) {
            return;
        }

        let theme = getBackgroundTheme();
        let refreshTimeout: ReturnType<typeof setTimeout> | undefined;

        const handleThemeChange = () => {
            // this event is also sent for changes that don't affect the background color
            const newTheme = getBackgroundTheme();
            if (newTheme === theme) {
                return;
            }

            theme = newTheme;

            clearTimeout(refreshTimeout);
            setIsRefreshing(true);
            refreshTimeout = setTimeout(() => setIsRefreshing(false), OVERLAY_REFRESH_DURATION_MS);
        };

        window.addEventListener(BACKGROUND_THEME_CHANGE_EVENT, handleThemeChange);

        return () => {
            clearTimeout(refreshTimeout);
            window.removeEventListener(BACKGROUND_THEME_CHANGE_EVENT, handleThemeChange);
        };
    }, []);

    return isRefreshing ? null : <ModalOverlay />;
}
