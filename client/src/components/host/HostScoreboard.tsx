
import { Box, Grid, Stack, Text } from "@chakra-ui/react";
import { getSortedSessionPlayerIDs, LeaderboardType, SessionState, SocketID } from "jparty-shared";
import { useContext, useRef } from "react";
import { PiCrownSimpleFill } from "react-icons/pi";

import { LayoutContext } from "../common/Layout";
import { formatDollarValueString, getScoreFontSize } from "../../misc/client-utils";

const LEADERBOARD_SPOT_LABELS: Record<LeaderboardType, string> = {
    [LeaderboardType.AllTime]: "on the all time leaderboard",
    [LeaderboardType.Monthly]: "on the monthly leaderboard",
    [LeaderboardType.Weekly]: "on the weekly leaderboard"
};

const MAX_STACK_SIZE = 5;
const MAX_NUM_STACKS = 4;

// splits players into as few stacks as possible while keeping the stack sizes balanced (e.g. 6 players is 3 + 3, not 5 + 1)
function getPlayerStacks(sortedPlayerIDs: SocketID[]) {
    const remainingPlayerIDs = sortedPlayerIDs.slice(0, MAX_STACK_SIZE * MAX_NUM_STACKS);
    const playerStacks: SocketID[][] = [];

    for (let numStacks = Math.ceil(remainingPlayerIDs.length / MAX_STACK_SIZE); numStacks > 0; numStacks--) {
        playerStacks.push(remainingPlayerIDs.splice(0, Math.ceil(remainingPlayerIDs.length / numStacks)));
    }

    return playerStacks;
}

export default function HostScoreboard() {
    const context = useContext(LayoutContext);

    const frozenSessionPlayersRef = useRef(context.sessionPlayers);
    if (context.sessionState === SessionState.GameOver) {
        frozenSessionPlayersRef.current = context.sessionPlayers;
    }

    const sessionPlayers = frozenSessionPlayersRef.current;
    const sortedPlayerIDs = getSortedSessionPlayerIDs(sessionPlayers);
    const playerStacks = getPlayerStacks(sortedPlayerIDs);

    const getPlayerBox = (playerID: SocketID, stackIndex: number) => {
        const player = sessionPlayers[playerID];
        const isLeader = (playerID === sortedPlayerIDs[0]) && (player.score > 0);

        return (
            <Stack key={player.publicID} className={`scoreboard-player-box ${stackIndex % 2 === 0 ? "even" : "odd"}`} direction={"row"}>
                {/* signature */}
                <Box className={"child-box"} marginRight={"0.5em"} height={"7em"} width={"7em"} flexShrink={0} display={"flex"} justifyContent={"center"} alignItems={"center"}>
                    <img src={player.signatureImageBase64} />
                </Box>

                {/* name and score */}
                <Box className={"child-box"} minWidth={0} height={"7em"} paddingLeft={"0.5em"} flexGrow={1}>
                    <Stack direction={"column"} paddingRight={"1em"} overflow={"hidden"}>
                        <Box textAlign={"left"} whiteSpace={"nowrap"}>
                            <Stack direction={"row"} gap={"0.2em"} fontSize={"1.5em"}>
                                <Box position={"relative"} top={"0.35em"} flexShrink={0}>
                                    {isLeader && <PiCrownSimpleFill style={{ display: "block" }} />}
                                </Box>
                                <Text as={"b"} isTruncated>{player.name}</Text>
                                {player.claimedLeaderboardSpot && (
                                    // only takes the space left over by the player's name
                                    <Text fontSize={"0.8em"} alignSelf={"center"} flex={"1 1 0"} isTruncated>
                                        <i>(#{player.claimedLeaderboardSpot.spot} {LEADERBOARD_SPOT_LABELS[player.claimedLeaderboardSpot.type]})</i>
                                    </Text>
                                )}
                            </Stack>
                        </Box>

                        <Box textAlign={"left"} whiteSpace={"nowrap"}>
                            <Text fontSize={getScoreFontSize(player.score, 4)} position={"relative"} bottom={"0.3em"}>
                                <i>{formatDollarValueString(player.score)}</i>
                            </Text>
                        </Box>
                    </Stack>
                </Box>
            </Stack>
        );
    };

    const fontSize = playerStacks.length ? `min(1em, ${7.5 / playerStacks[0].length}vh, ${3.6 / playerStacks.length}vw)` : undefined;

    return (
        // equal width columns: every stack is as wide as the widest one needs to be, until they run out of space
        <Grid gridAutoFlow={"column"} gridAutoColumns={"minmax(0, 1fr)"} gap={"1em"} fontSize={fontSize} width={"fit-content"} maxWidth={"92vw"} marginLeft={"auto"} marginRight={"auto"}>
            {playerStacks.map((playerIDs, index) => (
                <Stack key={index} direction={"column"} gap={"1em"} minWidth={"calc(15vw + 8em)"}>
                    {playerIDs.map(getPlayerBox)}
                </Stack>
            ))}
        </Grid>
    );
}
