
import { Box, Text } from "@chakra-ui/react";
import { PlayerSocket, SessionState, SessionTimeoutType } from "jparty-shared";
import { useContext, useEffect, useState } from "react";
import { AwesomeButton } from "react-awesome-button";

import { LayoutContext } from "../common/Layout";
import { useActionWindow } from "../../misc/action-window";
import { primeKeyboard, releaseKeyboard } from "../../misc/keyboard";
import { emitAction, estimateServerTimeMs } from "../../misc/socket";

import "react-awesome-button/dist/styles.css";
import "../../style/components/PlayerBuzzer.css";

export let buzzerUnmountTimeMs = 0;

// this is stored outside of the component so that it's remembered if the player checks the scoreboard and comes back
let buzzedWindowID: number | undefined;

// the buzzer is on screen from the moment that a clue starts being read, but it's locked until the buzz window opens
export default function PlayerBuzzer() {
    const context = useContext(LayoutContext);
    const [buzzWindow, isWindowOpen] = useActionWindow(SessionTimeoutType.BuzzWindow, context.sessionState === SessionState.ClueTossup);
    const [, setNumBuzzUpdates] = useState(0);

    // keep showing that we buzzed until this component is gone. the only time our last buzz is irrelevant is while a new clue is being read
    const hasBuzzed = !!buzzWindow && (buzzWindow.id === buzzedWindowID) && (context.sessionState !== SessionState.ReadingClue);
    const isArmed = isWindowOpen && !hasBuzzed;

    useEffect(() => {
        return () => {
            buzzerUnmountTimeMs = Date.now();
        };
    }, []);

    const updateBuzzedWindowID = (windowID: number | undefined) => {
        buzzedWindowID = windowID;
        setNumBuzzUpdates(numBuzzUpdates => numBuzzUpdates + 1);
    }

    const attemptBuzz = () => {
        if (!isArmed || !buzzWindow) {
            return;
        }

        updateBuzzedWindowID(buzzWindow.id);

        // if we end up being chosen to respond, we want the keyboard to be ready
        primeKeyboard();

        // the server judges buzzes by when they were tapped, so it doesn't matter how long this takes to get there
        emitAction(PlayerSocket.Buzz, [buzzWindow.id, estimateServerTimeMs(Date.now())], () => {
            if (buzzedWindowID === buzzWindow.id) {
                updateBuzzedWindowID(undefined);
                releaseKeyboard();
            }
        });
    }

    let text = "GET READY...";
    if (hasBuzzed) {
        text = "BUZZED!";
    }
    else if (isArmed) {
        text = "BUZZ";
    }

    return (
        <Box onClick={attemptBuzz}>
            <AwesomeButton className={"buzzer"} type={"danger"} disabled={!isArmed}>
                <Text className={isArmed ? "buzzer-text" : ""} fontSize={isArmed ? "3em" : "2em"}>{text}</Text>
            </AwesomeButton>
        </Box>
    );
}
