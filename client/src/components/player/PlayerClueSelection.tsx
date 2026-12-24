
import { Box, Button, Heading, Stack, Text } from "@chakra-ui/react";
import { PlayerSocket, TriviaClue } from "jparty-shared";
import { useContext, useEffect, useState } from "react";
import { FaArrowLeft, FaArrowRight } from "react-icons/fa";

import FormattedDollarValue from "../common/FormattedDollarValue";
import { LayoutContext } from "../common/Layout";
import { emitAction } from "../../misc/socket";
import { LocalStorageKey } from "../../misc/ui-constants";

import "../../style/components/PlayerClueSelection.css";

export default function PlayerClueSelection() {
    const context = useContext(LayoutContext);
    const [categoryIndex, setCategoryIndex] = useState(-1);
    const [selectedClueIndex, setSelectedClueIndex] = useState(-1);

    const [pendingClueIndex, setPendingClueIndex] = useState(-1);

    const hasSelectedClue = selectedClueIndex >= 0;

    const hasActiveReversalVote = Object.values(context.sessionPlayers).some(player =>
        player.clueDecisionInfo && !player.clueDecisionInfo.isReversal && (player.clueDecisionInfo.reversalVoterIDs.length > 0));

    const isConfirmingClue = hasActiveReversalVote && (pendingClueIndex >= 0);

    useEffect(() => {
        if (!hasActiveReversalVote) {
            setPendingClueIndex(-1);
        }
    }, [hasActiveReversalVote]);

    const updateCategoryIndex = (categoryIndex: number) => {
        setCategoryIndex(categoryIndex);
        localStorage.setItem(LocalStorageKey.CategoryIndex, `${categoryIndex}`);
    }

    useEffect(() => {
        if (!context.triviaRound || (categoryIndex >= 0)) {
            return;
        }

        const numCategories = context.triviaRound.settings.numCategories;

        // if possible, default to whatever was the last category this player selected
        let defaultCategoryIndex = parseInt(localStorage[LocalStorageKey.CategoryIndex]);
        if (isNaN(defaultCategoryIndex)) {
            defaultCategoryIndex = 0;
        }

        defaultCategoryIndex = Math.min(Math.max(defaultCategoryIndex, 0), numCategories - 1);

        // if that category is finished, fall back to the nearest category that's still open
        if (context.triviaRound.categories[defaultCategoryIndex].completed) {
            for (let distance = 1; distance < numCategories; distance++) {
                const rightIndex = defaultCategoryIndex + distance;
                if ((rightIndex < numCategories) && !context.triviaRound.categories[rightIndex].completed) {
                    defaultCategoryIndex = rightIndex;
                    break;
                }

                const leftIndex = defaultCategoryIndex - distance;
                if ((leftIndex >= 0) && !context.triviaRound.categories[leftIndex].completed) {
                    defaultCategoryIndex = leftIndex;
                    break;
                }
            }
        }

        setCategoryIndex(defaultCategoryIndex);
    }, [context.triviaRound, categoryIndex]);

    const emitSelectClue = (clueIndex: number) => {
        if (hasSelectedClue) {
            return;
        }

        setPendingClueIndex(-1);
        setSelectedClueIndex(clueIndex);

        localStorage.setItem(LocalStorageKey.CategoryIndex, `${categoryIndex}`);
        emitAction(PlayerSocket.SelectClue, [categoryIndex, clueIndex], () => setSelectedClueIndex(-1));
    }

    const handleClueClick = (clueIndex: number) => {
        if (hasSelectedClue) {
            return;
        }

        // selecting a clue clears the recent decisions, which would cut the vote short
        if (hasActiveReversalVote) {
            setPendingClueIndex(clueIndex);
        }
        else {
            emitSelectClue(clueIndex);
        }
    }

    const getNextLeftCategoryIndex = () => {
        if (!context.triviaRound) {
            return;
        }

        if (categoryIndex === 0) {
            return;
        }

        for (let i = (categoryIndex - 1); i >= 0; i--) {
            if (!context.triviaRound.categories[i].completed) {
                return i;
            }
        }
    }

    const getNextRightCategoryIndex = () => {
        if (!context.triviaRound) {
            return;
        }

        if (categoryIndex === (context.triviaRound.settings.numCategories - 1)) {
            return;
        }

        for (let i = (categoryIndex + 1); i < context.triviaRound.settings.numCategories; i++) {
            if (!context.triviaRound.categories[i].completed) {
                return i;
            }
        }
    }

    const nextLeftCategoryIndex = getNextLeftCategoryIndex();
    const nextRightCategoryIndex = getNextRightCategoryIndex();
    const canGoLeft = !hasSelectedClue && !isConfirmingClue && nextLeftCategoryIndex !== undefined;
    const canGoRight = !hasSelectedClue && !isConfirmingClue && nextRightCategoryIndex !== undefined;

    return (
        <Box className={"mobile-box"} padding={"1em"}>
            <Heading size={"lg"} className={"logo-text"}>tap to select a clue</Heading>

            <Stack direction={"column"} marginTop={"1em"} gap={"1em"} className={"board-text"}>
                <Stack direction={"row"} justifyContent={"center"} alignItems={"center"}>
                    <Box className={"arrow-box"} onClick={() => canGoLeft && updateCategoryIndex(nextLeftCategoryIndex)} pointerEvents={canGoLeft ? "auto" : "none"}>
                        {canGoLeft && <FaArrowLeft />}
                    </Box>

                    <Box id={"selected-category-box"} className={"child-box"}>
                        {context.triviaRound?.categories[categoryIndex]?.name.toUpperCase()}
                    </Box>

                    <Box className={"arrow-box"} onClick={() => canGoRight && updateCategoryIndex(nextRightCategoryIndex)} pointerEvents={canGoRight ? "auto" : "none"}>
                        {canGoRight && <FaArrowRight />}
                    </Box>
                </Stack>

                {!isConfirmingClue && context.triviaRound?.categories[categoryIndex]?.clues.map((clue: TriviaClue, index: number) => {
                    if (!clue.completed) {
                        return (
                            <Box key={index} className={"child-box"} fontSize={"2em"} display={"flex"} justifyContent={"center"} alignItems={"center"} onClick={() => handleClueClick(index)}
                                opacity={(hasSelectedClue && (index !== selectedClueIndex)) ? 0.3 : 1} transform={(index === selectedClueIndex) ? "scale(1.05)" : undefined}
                                transition={"opacity 0.15s, transform 0.15s"}>
                                <FormattedDollarValue value={clue.value} signOffsetY={"-3%"} />
                            </Box>
                        );
                    }
                })}
            </Stack>

            {isConfirmingClue && (
                <Box className={"child-box"} padding={"0.5em"} margin={"0.5em"} marginTop={"1em"}>
                    <Text>are you sure? someone has voted to reverse a clue decision. selecting a clue will end the vote</Text>
                    <Stack direction={"row"} justifyContent={"center"}>
                        <Button onClick={() => emitSelectClue(pendingClueIndex)} size={"sm"} margin={"0.5em"} colorScheme={"blue"}>yes, select clue</Button>
                        <Button onClick={() => setPendingClueIndex(-1)} size={"sm"} margin={"0.5em"}>not yet</Button>
                    </Stack>
                </Box>
            )}
        </Box>
    );
}