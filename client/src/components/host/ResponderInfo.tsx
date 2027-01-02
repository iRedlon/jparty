
import { Box, Heading, Stack, Text } from "@chakra-ui/react";
import { getSortedSessionPlayerIDs, Player, PlayerResponseType, SessionState, TriviaClue, TriviaClueDecision } from "jparty-shared";
import { useContext, useRef } from "react";
import { CSSTransition, SwitchTransition } from "react-transition-group";

import { LayoutContext } from "../common/Layout";
import { formatDollarValueString } from "../../misc/client-utils";

import "../../style/components/ResponderInfo.css";

interface ResponderInfoProps {
    triviaClue: TriviaClue,
    responder: Player | undefined,
    responseType: PlayerResponseType,
    showClueDecision?: boolean,
    numSubmittedResponders?: number,
    numResponders?: number
}

const MAX_CORRECT_RESPONDER_NAMES_LENGTH = 45;

// show as many full names as we can fit on one line, and count the rest
function getCorrectResponderNamesString(names: string[]) {
    let numShownNames = 1;
    while ((numShownNames < names.length) && (names.slice(0, numShownNames + 1).join(", ").length <= MAX_CORRECT_RESPONDER_NAMES_LENGTH)) {
        numShownNames++;
    }

    const numHiddenNames = names.length - numShownNames;
    return names.slice(0, numShownNames).join(", ") + (numHiddenNames ? ` +${numHiddenNames} more` : "");
}

export default function ResponderInfo({ triviaClue, responder, responseType, showClueDecision, numSubmittedResponders, numResponders }: ResponderInfoProps) {
    const responderInfoRef = useRef(null);
    const clueDecisionRef = useRef(null);

    const context = useContext(LayoutContext);

    const showResponderInfo = (context.sessionState !== SessionState.ReadingClue) && (context.sessionState !== SessionState.ClueTossup);
    const isWagerResponse = context.sessionState === SessionState.WagerResponse;
    const isClueResponse = context.sessionState === SessionState.ClueResponse;
    const isResponse = isWagerResponse || isClueResponse;

    const showSubmittedResponders = triviaClue.isAllPlayClue() && isResponse;
    const showAllPlayResults = triviaClue.isAllPlayClue() && (context.sessionState === SessionState.ReadingClueDecision) && !responder;

    let responderInfoState: any = "none";
    let responderInfoBox = <></>;

    if (showResponderInfo) {
        if (showSubmittedResponders) {
            responderInfoState = isWagerResponse ? "submitted-wager-responses" : "submitted-clue-responses";
            responderInfoBox = (
                <Box className={"box submitted-responders-box"}>
                    <Heading size={"lg"} fontFamily={"clue"}>{numSubmittedResponders}/{numResponders} players submitted</Heading>
                </Box>
            );
        }
        else if (showAllPlayResults) {
            const correctResponderNames = getSortedSessionPlayerIDs(context.sessionPlayers)
                .map(playerID => context.sessionPlayers[playerID])
                .filter(player => player && player.clueDecisionInfo &&
                    (player.clueDecisionInfo.clue.id === triviaClue.id) &&
                    (player.clueDecisionInfo.decision === TriviaClueDecision.Correct))
                .map(player => player.name.toUpperCase());

            const numCorrectResponders = correctResponderNames.length;
            const responderNamesString = getCorrectResponderNamesString(correctResponderNames);

            responderInfoState = "all-play-results";
            responderInfoBox = (
                <Box className={"box"} width={"50vw"} height={"7em"} marginLeft={"auto"} marginRight={"auto"}>
                    <Stack direction={"column"} justifyContent={"center"} spacing={0} height={"100%"} whiteSpace={"nowrap"}>
                        {numCorrectResponders ? (
                            <>
                                <Text fontSize={"1.5em"}><b>{(numCorrectResponders === 1) ? "1 CORRECT RESPONSE" : `${numCorrectResponders} CORRECT RESPONSES`}</b></Text>
                                <Text fontSize={`min(2em, ${60 / responderNamesString.length}vw)`}><i>{responderNamesString}</i></Text>
                            </>
                        ) : (
                            <Text fontSize={"1.5em"}><b>NO CORRECT RESPONSES</b></Text>
                        )}
                    </Stack>
                </Box>
            );
        }
        else if (responder) {
            let response = "";

            if (responseType === PlayerResponseType.Wager) {
                response = formatDollarValueString(responder.responses[responseType]);
            }
            else {
                response = responder.responses[responseType];
            }

            let clueDecisionInfo = responder.clueDecisionInfo;
            let decisionModifier = 1;

            if (clueDecisionInfo && (clueDecisionInfo.decision === TriviaClueDecision.Incorrect)) {
                decisionModifier = -1;
            }

            // label our current state with responder public ID so we're forced to animate between each responder
            responderInfoState = responder.publicID;
            responderInfoBox = (
                <Stack direction={"row"} justifyContent={"center"}>
                    <SwitchTransition>
                        <CSSTransition key={showClueDecision ? "show-clue-decision" : "show-signature"} nodeRef={clueDecisionRef} timeout={500} classNames={"clue-decision"}
                            appear mountOnEnter unmountOnExit>

                            <Box id={"signature-box"} className={"box"} padding={showClueDecision ? "1em" : "0em"}>
                                <Box ref={clueDecisionRef}>
                                    {(showClueDecision && clueDecisionInfo) ?
                                        <>
                                            <Text><b>{clueDecisionInfo.decision.toUpperCase()}</b></Text>
                                            {clueDecisionInfo.decision !== TriviaClueDecision.NeedsMoreDetail && <Heading className={"board-text"} fontWeight={0}>
                                                <Text fontSize={"0.75em"}>{formatDollarValueString(clueDecisionInfo.clueValue * decisionModifier)}</Text>
                                            </Heading>}
                                        </> :
                                        <>
                                            <img src={responder.signatureImageBase64} />
                                        </>}
                                </Box>
                            </Box>
                        </CSSTransition>
                    </SwitchTransition>

                    <Box className={"box"} padding={"1em"} width={isWagerResponse ? "15vw" : "25vw"} height={"7em"}>
                        {
                            responder && (
                                <Stack direction={"column"} paddingLeft={"0.5em"} marginLeft={"-0.5em"} paddingRight={"1em"} overflow={"hidden"}>
                                    <Box textAlign={"left"}>
                                        <b>{responder.name.toUpperCase()}</b>
                                    </Box>

                                    <Box textAlign={"left"} fontSize={"2em"} whiteSpace={"nowrap"}>
                                        <i>{response}</i>
                                    </Box>
                                </Stack>
                            )
                        }
                    </Box>
                </Stack>
            );
        }
    }

    const timeout = responderInfoState === "none" ? 0 : 500;

    return (
        <SwitchTransition>
            <CSSTransition key={responderInfoState} nodeRef={responderInfoRef} timeout={timeout} classNames={"responder-info"}
                appear mountOnEnter unmountOnExit>

                <Box ref={responderInfoRef} id={"responder-info-box"}>
                    {responderInfoBox}
                </Box>
            </CSSTransition>
        </SwitchTransition>
    );
}