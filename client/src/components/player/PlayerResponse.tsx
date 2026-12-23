
import { Box, Button, Heading, Input, Text } from "@chakra-ui/react";
import { parseWager, Player, PlayerResponseType, PlayerSocket, ServerSocket, SessionState, SessionTimeoutType } from "jparty-shared";
import { useContext, useEffect, useRef, useState } from "react";

import { LayoutContext } from "../common/Layout";
import { getActionWindow, useActionWindow } from "../../misc/action-window";
import { formatDollarValueString } from "../../misc/client-utils";
import { emitAction, socket } from "../../misc/socket";

// whatever the player has typed so far. this is stored outside of the component so that it's never lost, even if the player checks the scoreboard or disconnects
interface ResponseDraft {
    windowID: number,
    response: string,
    submitted: boolean
}

let draft: ResponseDraft | undefined;

function emitDraft() {
    // don't let these pile up while we're disconnected. we only care about the latest one, and it'll be included when we submit
    if (draft && socket.connected) {
        socket.emit(PlayerSocket.UpdateResponse, draft.response, draft.windowID);
    }
}

// catch the server up on anything that was typed while we were disconnected
socket.on(ServerSocket.UpdateSessionName, () => {
    if (draft && !draft.submitted && (draft.windowID === getActionWindow(SessionTimeoutType.ResponseWindow)?.id)) {
        emitDraft();
    }
});

interface PlayerResponseProps {
    player: Player,
    responseType: PlayerResponseType
}

export default function PlayerResponse({ player, responseType }: PlayerResponseProps) {
    const context = useContext(LayoutContext);
    const [response, setResponse] = useState("");
    const [submitted, setSubmitted] = useState(false);
    const [responseWindow, isWindowOpen] = useActionWindow(SessionTimeoutType.ResponseWindow, true);
    const inputRef = useRef<HTMLInputElement>(null);

    // if we're the only one responding, there's nobody we need to stay in sync with. so we can start as soon as we're ready
    const isSpotlightResponder = context.sessionPlayers[context.spotlightResponderID]?.publicID === player.publicID;
    const canRespond = (isSpotlightResponder || isWindowOpen) && !submitted;

    // if we were already in the middle of responding, this will restore whatever our response was
    useEffect(() => {
        if (draft && (draft.windowID === responseWindow?.id)) {
            setResponse(draft.response);
            setSubmitted(draft.submitted);
            return;
        }

        setSubmitted(false);

        switch (context.sessionState) {
            case SessionState.ClueResponse:
                {
                    setResponse(player.responses[PlayerResponseType.Clue]);
                }
                break;
            case SessionState.WagerResponse:
                {
                    const wager = player.responses[PlayerResponseType.Wager];
                    setResponse(wager ? wager + "" : "");
                }
                break;
        }
    }, [context.sessionState, responseWindow?.id]);

    useEffect(() => {
        if (canRespond) {
            inputRef.current?.focus();
        }
    }, [canRespond]);

    const emitUpdateResponse = (response: string) => {
        if (!canRespond || !responseWindow) {
            return;
        }

        setResponse(response);

        draft = { windowID: responseWindow.id, response: response, submitted: false };
        emitDraft();
    }

    const emitSubmitResponse = () => {
        if (!canRespond || !responseWindow) {
            return;
        }

        const submittedDraft = { windowID: responseWindow.id, response: response, submitted: true };
        draft = submittedDraft;
        setSubmitted(true);

        emitAction(PlayerSocket.SubmitResponse, [response, responseWindow.id], () => {
            if (draft === submittedDraft) {
                draft = { ...submittedDraft, submitted: false };
                setSubmitted(false);
            }
        });
    }

    const submitText = submitted ? "submitted!" : "submit";

    switch (responseType) {
        case PlayerResponseType.Wager:
            {
                const isWagerInvalid = () => {
                    if (!response) {
                        return false;
                    }

                    const wager = parseWager(response);
                    return isNaN(wager) || wager < player.minWager || wager > player.maxWager;
                }

                const getClampedWager = () => {
                    const wager = parseWager(response);

                    if (isNaN(wager)) {
                        return 0;
                    }

                    return Math.min(Math.max(wager, player.minWager), player.maxWager);
                }

                return (
                    <Box className={"mobile-box"} padding={"2em"}>
                        <Heading size={"lg"} className={"logo-text"}>you may wager up to {formatDollarValueString(player.maxWager)}</Heading>
                        <Input
                            ref={inputRef}
                            onChange={(e) => emitUpdateResponse(e.target.value)}
                            value={response} min={player.minWager} max={player.maxWager}
                            isInvalid={isWagerInvalid()} isDisabled={!canRespond}
                            marginTop={"0.5em"} marginBottom={"1em"} type={"tel"} />

                        <Button onClick={emitSubmitResponse} isDisabled={!canRespond || !response} colorScheme={"blue"}>{submitText}</Button>
                        {isWagerInvalid() && <Text marginTop={"0.5em"}>Wager will be clamped to {formatDollarValueString(getClampedWager())}</Text>}
                    </Box>
                );
            }
        default:
            {
                return (
                    <Box className={"mobile-box"} padding={"2em"}>
                        <Heading size={"lg"} className={"logo-text"}>enter your response</Heading>
                        <Input ref={inputRef} marginTop={"0.5em"} value={response} onChange={(e) => emitUpdateResponse(e.target.value)} isDisabled={!canRespond} />
                        <Button onClick={emitSubmitResponse} isDisabled={!canRespond || !response} colorScheme={"blue"} marginTop={"1em"}>{submitText}</Button>
                    </Box>
                );
            }
    }
}
