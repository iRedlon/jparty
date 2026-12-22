
import { Box, Text } from "@chakra-ui/react";
import { useEffect, useState } from "react";

import { ConnectionStatus, useConnectionStatus } from "../../misc/socket";
import { Layer } from "../../misc/ui-constants";

// most reconnects are over before anyone would've noticed. don't draw attention to those
const SHOW_DELAY_MS = 750;

export default function ConnectionStatusAlert() {
    const status = useConnectionStatus();
    const [visible, setVisible] = useState(false);

    const isDisconnected = (status === ConnectionStatus.Reconnecting) || (status === ConnectionStatus.Replaced);

    useEffect(() => {
        if (!isDisconnected) {
            setVisible(false);
            return;
        }

        const timeout = setTimeout(() => setVisible(true), SHOW_DELAY_MS);
        return () => clearTimeout(timeout);
    }, [isDisconnected]);

    if (!visible) {
        return null;
    }

    return (
        <Box role={"status"} position={"fixed"} top={"0.5em"} left={"50%"} transform={"translateX(-50%)"} zIndex={Layer.ServerMessageAlert}
            backgroundColor={"blackAlpha.800"} color={"white"} borderRadius={"full"} paddingX={"1em"} paddingY={"0.25em"} pointerEvents={"none"}>
            <Text whiteSpace={"nowrap"}>{(status === ConnectionStatus.Replaced) ? "jparty is open in another tab" : "reconnecting..."}</Text>
        </Box>
    );
}
