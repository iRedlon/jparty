
import { isIOS, isIPad13 } from "react-device-detect";

// iOS will only open the keyboard in direct response to a tap. by the time a player is actually prompted to respond, their tap on the buzzer is long gone
// so we open the keyboard during that tap by focusing an invisible input. iOS is then happy to leave it open when we move focus to the real input
let hiddenInput: HTMLInputElement | undefined;

export function primeKeyboard() {
    if (!isIOS && !isIPad13) {
        return;
    }

    if (!hiddenInput) {
        hiddenInput = document.createElement("input");
        hiddenInput.setAttribute("aria-hidden", "true");
        hiddenInput.tabIndex = -1;

        // iOS zooms in on any input with a font smaller than 16px
        hiddenInput.style.cssText = "position: fixed; top: 0; left: 0; width: 1px; height: 1px; opacity: 0; font-size: 16px; pointer-events: none;";
        document.body.appendChild(hiddenInput);
    }

    hiddenInput.value = "";
    hiddenInput.focus({ preventScroll: true });
}

// close the keyboard again, unless something else is using it now
export function releaseKeyboard() {
    if (hiddenInput && (document.activeElement === hiddenInput)) {
        hiddenInput.blur();
    }
}
