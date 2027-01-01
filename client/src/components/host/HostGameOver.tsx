
import { Box, Button, Heading, Stack } from "@chakra-ui/react";
import { AudioType, HostSocket, SessionState } from "jparty-shared";
import { useContext } from "react";

import HostScoreboard from "./HostScoreboard";
import { LayoutContext } from "../common/Layout";
import { emitLeaveSession } from "../common/MenuPanel_Settings";
import { stopAudio } from "../../misc/audio";
import { DebugCommand, handleDebugCommand } from "../../misc/debug-command";
import { socket } from "../../misc/socket";

import "../../style/components/HostGameOver.css";

export default function HostGameOver() {
    const context = useContext(LayoutContext);

    const emitPlayAgain = () => {
        socket.emit(HostSocket.PlayAgain);
        stopAudio(AudioType.LongApplause);

        handleDebugCommand(DebugCommand.UpdateSessionState, SessionState.Lobby);
    }

    return (
        <Box id={"game-over-box"} className={"box"} padding={"1em"}>
            <Heading fontSize={"3em"} className={"logo-text"}>game over!</Heading>
            <Heading fontSize={"1.5em"} className={"logo-text"} marginBottom={"1em"}>thanks for playing</Heading>

            <HostScoreboard />

            <Stack direction={"row"} marginTop={"1em"} justifyContent={"center"}>
                <Button isDisabled={context.isSpectator} onClick={emitPlayAgain} colorScheme={"blue"} margin={"0.1em"}>back to lobby</Button>
                <Button onClick={() => emitLeaveSession(false)} colorScheme={"blue"} margin={"0.1em"}>quit</Button>
            </Stack>
        </Box>
    );
}