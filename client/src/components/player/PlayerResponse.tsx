
import { Box, Button, Heading, Input, Text } from "@chakra-ui/react";
import { parseWager, Player, PlayerResponseType, PlayerSocket, SessionState, SessionTimeoutType } from "jparty-shared";
import { FormEvent, useContext, useEffect, useRef, useState } from "react";

import { LayoutContext } from "../common/Layout";
import { useActionWindow } from "../../misc/action-window";
import { formatDollarValueString } from "../../misc/client-utils";
import { emitAction, socket } from "../../misc/socket";

interface ResponseDraft {
    windowID: number,
    response: string,
    submitted: boolean
}

let draft: ResponseDraft | undefined;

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

        if (socket.connected) {
            socket.emit(PlayerSocket.UpdateResponse, response, responseWindow.id);
        }
    }

    const emitSubmitResponse = () => {
        if (!canRespond || !responseWindow || !response) {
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

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        emitSubmitResponse();
    }

    // iOS can lose a tap on this button while the keyboard is open, so submit as soon as it's touched instead of waiting for a click
    const submitButton = (
        <Button type={"submit"} onTouchStart={emitSubmitResponse} isDisabled={!canRespond || !response} colorScheme={"blue"}>
            {submitted ? "submitted!" : "submit"}
        </Button>
    );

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
                        <form onSubmit={handleSubmit} autoComplete={"off"}>
                            <Input
                                ref={inputRef}
                                onChange={(e) => emitUpdateResponse(e.target.value)}
                                value={response} min={player.minWager} max={player.maxWager}
                                isInvalid={isWagerInvalid()} isDisabled={!canRespond}
                                marginTop={"0.5em"} marginBottom={"1em"} type={"tel"} enterKeyHint={"send"} />

                            {submitButton}
                        </form>
                        {isWagerInvalid() && <Text marginTop={"0.5em"}>Wager will be clamped to {formatDollarValueString(getClampedWager())}</Text>}
                    </Box>
                );
            }
        default:
            {
                return (
                    <Box className={"mobile-box"} padding={"2em"}>
                        <Heading size={"lg"} className={"logo-text"}>enter your response</Heading>
                        <form onSubmit={handleSubmit} autoComplete={"off"}>
                            <Input ref={inputRef} marginTop={"0.5em"} marginBottom={"1em"} value={response} onChange={(e) => emitUpdateResponse(e.target.value)}
                                isDisabled={!canRespond} enterKeyHint={"send"} />

                            {submitButton}
                        </form>
                    </Box>
                );
            }
    }
}
