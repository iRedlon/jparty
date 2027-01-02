
import { Box, Button, Heading, Stack } from "@chakra-ui/react";
import { Player, PlayerSocket, SIGNATURE_IMAGE_SIZE_PX, SIGNATURE_STROKE_WIDTH_PX } from "jparty-shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { HexColorPicker } from "react-colorful";
import { FaBomb, FaRedo, FaUndo } from "react-icons/fa";
import { CanvasPath, ReactSketchCanvas, ReactSketchCanvasRef } from "react-sketch-canvas";

import { emitAction, socket } from "../../misc/socket";
import { Layer } from "../../misc/ui-constants";
import useClickOutside from "../../misc/use-click-outside";

import "../../style/components/PlayerSignature.css";

// signatures are a lot bigger than anything else we send, so give them more time to get there before trying again
const SIGNATURE_RETRY_DELAY_MS = 5000;

const STROKE_UPDATE_INTERVAL_MS = 33;

interface PlayerSignatureProps {
    player: Player,
    setIsEditingSignature: Function
}

export default function PlayerSignature({ player, setIsEditingSignature }: PlayerSignatureProps) {
    const canvasRef = useRef<ReactSketchCanvasRef>(null);
    const canvasBoxRef = useRef<HTMLDivElement>(null);
    const isDrawingRef = useRef(false);
    const lastStrokeUpdateTimeMsRef = useRef(0);
    const colorPickerRef = useRef(null);
    const didLoadSignatureRef = useRef(false);

    const [color, setColor] = useState("black");
    const [numEdits, setNumEdits] = useState(0);
    const latestEditRef = useRef(0);
    const [isColorPickerOpen, setIsColorPickerOpen] = useState(false);

    const close = useCallback(() => setIsColorPickerOpen(false), []);
    useClickOutside(colorPickerRef, close);

    useEffect(() => {
        if (didLoadSignatureRef.current) {
            return;
        }

        didLoadSignatureRef.current = true;

        // load each stroke separately so that they can be undone one at a time
        player.signatureCanvasPath.forEach(path => canvasRef.current?.loadPaths([path]));
    }, []);

    // the canvas needs to render an edit before we can export it
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!numEdits || !canvas) {
            return;
        }

        latestEditRef.current = numEdits;

        Promise.all([canvas.exportImage("png", { width: SIGNATURE_IMAGE_SIZE_PX, height: SIGNATURE_IMAGE_SIZE_PX }), canvas.exportPaths()])
            .then(([imageBase64, canvasPath]) => {
                // exports can finish out of order
                if (latestEditRef.current === numEdits) {
                    emitAction(PlayerSocket.UpdateSignature, [imageBase64, canvasPath], undefined, { retryDelayMs: SIGNATURE_RETRY_DELAY_MS, replacePrevious: true });
                }
            })
            .catch(e => console.error(e));
    }, [numEdits]);

    const onStroke = () => {
        setNumEdits(numEdits => numEdits + 1);
        setIsColorPickerOpen(false);
    }

    // show the host each stroke while it's still being drawn
    const emitUpdateStroke = (canvasPath: CanvasPath[]) => {
        const stroke = canvasPath[canvasPath.length - 1];
        const canvasSizePx = canvasBoxRef.current?.clientWidth;

        if (!isDrawingRef.current || !stroke || !canvasSizePx || ((Date.now() - lastStrokeUpdateTimeMsRef.current) < STROKE_UPDATE_INTERVAL_MS)) {
            return;
        }

        lastStrokeUpdateTimeMsRef.current = Date.now();

        const scale = SIGNATURE_IMAGE_SIZE_PX / canvasSizePx;
        const points = stroke.paths.map(({ x, y }) => `${Math.round(x * scale)},${Math.round(y * scale)}`).join(" ");

        socket.volatile.emit(PlayerSocket.UpdateSignatureStroke, { color: stroke.strokeColor, points: points });
    }

    const undo = () => {
        canvasRef.current?.undo();
        onStroke();
    }

    const redo = () => {
        canvasRef.current?.redo();
        onStroke();
    }

    const clearCanvas = () => {
        canvasRef.current?.clearCanvas();
        onStroke();
    }

    return (
        <Box className={"mobile-box"} padding={"1em"}>
            <Heading className={"logo-text"} fontSize={"3em"}>jparty!</Heading>
            <Button onClick={() => setIsEditingSignature(false)} size={"sm"} margin={"0.5em"}>back to scoreboard</Button>

            <Box ref={canvasBoxRef} className={"child-box"} height={"15em"} width={"15em"} marginLeft={"auto"} marginRight={"auto"} marginTop={"1em"}
                onPointerDown={() => isDrawingRef.current = true}
                onPointerUp={() => isDrawingRef.current = false}
                onPointerCancel={() => isDrawingRef.current = false}>
                <ReactSketchCanvas
                    ref={canvasRef}
                    style={{}}
                    onChange={emitUpdateStroke}
                    onStroke={onStroke}
                    strokeWidth={SIGNATURE_STROKE_WIDTH_PX}
                    strokeColor={color}
                />
            </Box>

            <Stack direction={"row"} justifyContent={"center"} marginTop={"1em"} paddingLeft={"1em"} paddingRight={"1em"}>
                <Box position={"relative"}>
                    <Box
                        outline={"black solid 2px"}
                        height={"1.25em"}
                        width={"1.25em"}
                        backgroundColor={color}
                        cursor={"pointer"}
                        onClick={() => setIsColorPickerOpen(!isColorPickerOpen)}
                    />

                    {isColorPickerOpen && (
                        <Box ref={colorPickerRef} position={"absolute"} zIndex={Layer.Fixed}>
                            <HexColorPicker className={"small"} color={color} onChange={setColor} />
                        </Box>
                    )}
                </Box>

                <Stack direction={"row"} marginLeft={"1em"} marginRight={"1em"}>
                    <FaUndo size={"1.25em"} cursor={"pointer"} onClick={undo} />
                    <FaRedo size={"1.25em"} cursor={"pointer"} onClick={redo} />
                </Stack>

                <FaBomb size={"1.25em"} cursor={"pointer"} onClick={clearCanvas} />
            </Stack>
        </Box>
    );
}