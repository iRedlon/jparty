
import { Feedback, getDateStamp, ServerSocket, ServerSocketMessage } from "jparty-shared";
import nodemailer from "nodemailer";
import { Socket } from "socket.io";

import { debugLog, LogCategory, logError, LogVerbosity } from "../misc/log";
import { getSession } from "../session/session-utils";

let mailConfig = {
    service: "gmail",
    auth: {
        user: process.env.FEEDBACK_EMAIL,
        pass: process.env.FEEDBACK_EMAIL_PASSWORD
    }
};

const canSendMail = !!process.env.FEEDBACK_EMAIL && !!process.env.FEEDBACK_EMAIL_PASSWORD;
const transporter = nodemailer.createTransport(mailConfig);

const MAX_FEEDBACK_MESSAGE_LENGTH = 2000;
const FEEDBACK_COOLDOWN_MS = 30 * 1000;

export function handleSubmitFeedback(socket: Socket, feedback: Feedback) {
    if (!feedback || (typeof feedback.message !== "string") || !feedback.message.trim()) {
        return;
    }

    const lastFeedbackTimeMs = (socket as any).lastFeedbackTimeMs || 0;
    if ((Date.now() - lastFeedbackTimeMs) < FEEDBACK_COOLDOWN_MS) {
        socket.emit(ServerSocket.Message, new ServerSocketMessage("Please wait a moment before submitting more feedback.", true));
        return;
    }

    (socket as any).lastFeedbackTimeMs = Date.now();

    const feedbackMessage = feedback.message.slice(0, MAX_FEEDBACK_MESSAGE_LENGTH);

    // no email credentials means there's nowhere to send this. log it instead
    if (!canSendMail) {
        debugLog(LogCategory.Email, `feedback email isn't set up. heard feedback: ${feedbackMessage}`, LogVerbosity.Normal);
        socket.emit(ServerSocket.Message, new ServerSocketMessage("Feedback isn't set up on this server, so your message wasn't sent.", true));
        return;
    }

    debugLog(LogCategory.Email, `heard feedback submission. attempting to send it as an email`, LogVerbosity.Normal);
    debugLog(LogCategory.Email, feedbackMessage, LogVerbosity.Verbose);

    const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

    let message = `<b>FEEDBACK</b><br><br>${escapeHtml(feedbackMessage).replace(/\n/g, "<br>")}`;

    const session = getSession((socket as any).sessionName);
    if (session) {
        const senderName = session.players[socket.id]?.name || "host";
        message += `<br><br><b>FROM</b><br><br>${escapeHtml(senderName)}`;
        message += `<br><br><b>SESSION</b><pre>${escapeHtml(JSON.stringify(session.getSnapshot(), null, 2))}</pre>`;
    }

    const mailOptions = {
        from: process.env.FEEDBACK_EMAIL,
        to: "isaacredlon@gmail.com",
        subject: `Feedback (${getDateStamp()})`,
        html: message
    };

    transporter.sendMail(mailOptions, (error) => {
        if (error) {
            logError(LogCategory.Email, "failed to send feedback email", error, session?.name);
        } else {
            socket.emit(ServerSocket.Message, new ServerSocketMessage(`Your feedback was submitted successfully. Thank you!`));
            debugLog(LogCategory.Email, `feedback was submitted successfully`, LogVerbosity.Normal);
        }
    });
}