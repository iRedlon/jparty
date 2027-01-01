
import dotenv from "dotenv";
import { decode } from "he";
import { TriviaCategoryAiringSchema, TriviaCategorySchema, TriviaClueDifficulty, TriviaFinalClueSchema } from "jparty-shared";
import { AnyBulkWriteOperation, MongoClient } from "mongodb";
import fs from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";

import { CATEGORY_COLLECTION_NAME, FINAL_CLUE_COLLECTION_NAME, TRIVIA_DB_NAME } from "./trivia-db";
import { debugLog, formatDebugLog, LogCategory, LogVerbosity } from "../misc/log";

const J_ARCHIVE_BASE_URL = "https://j-archive.com";
const J_ARCHIVE_USER_AGENT = "jparty-trivia-db-updater (jparty.io)";
const J_ARCHIVE_FETCH_TIMEOUT_DURATION_MS = 30 * 1000;

// j-archive's robots.txt asks for this delay
const J_ARCHIVE_REQUEST_DELAY_MS = 20 * 1000;

const MAX_FETCH_ATTEMPTS = 3;

const SAVED_GAMES_DIRECTORY = "j-archive-pages";
const PREVIEW_PATH = `${SAVED_GAMES_DIRECTORY}/preview.json`;

dotenv.config({ quiet: true });

// ======================
// j-archive.com scraper
// ======================

interface ScrapedGame {
    categories: TriviaCategorySchema[],
    finalClue?: TriviaFinalClueSchema
}

interface GameListing {
    gameID: number,
    airDate: string
}

let lastFetchTimeMs = 0;

async function fetchPage(url: string) {
    for (let attempt = 0; attempt < MAX_FETCH_ATTEMPTS; attempt++) {
        const remainingDelayMs = (lastFetchTimeMs + J_ARCHIVE_REQUEST_DELAY_MS) - Date.now();
        if (remainingDelayMs > 0) {
            await new Promise(resolve => setTimeout(resolve, remainingDelayMs));
        }

        lastFetchTimeMs = Date.now();

        try {
            const response = await fetch(url, {
                headers: { "User-Agent": J_ARCHIVE_USER_AGENT },
                signal: AbortSignal.timeout(J_ARCHIVE_FETCH_TIMEOUT_DURATION_MS)
            });

            if (response.ok) {
                return await response.text();
            }

            debugLog(LogCategory.TriviaDatabase, `got status: ${response.status} while fetching: ${url}`, LogVerbosity.Normal);
        }
        catch (e) {
            debugLog(LogCategory.TriviaDatabase, `network error while fetching: ${url}`, LogVerbosity.Normal);
        }
    }

    throw new Error(formatDebugLog(`failed to fetch: ${url}. run the same command again to pick up where this left off`));
}

// games don't change once they're archived, so each one only needs to be fetched once
async function getGamePage(gameID: number) {
    const savedGamePath = `${SAVED_GAMES_DIRECTORY}/game-${gameID}.html.gz`;
    if (fs.existsSync(savedGamePath)) {
        return gunzipSync(fs.readFileSync(savedGamePath)).toString("utf8");
    }

    const html = await fetchPage(`${J_ARCHIVE_BASE_URL}/showgame.php?game_id=${gameID}`);
    fs.writeFileSync(savedGamePath, gzipSync(html));

    return html;
}

// removes anything that isn't part of the text itself. how the text should look is up to the game
function cleanHTML(html: string) {
    // "3<sup>2</sup>" would read as "32" if we only removed the tags
    html = html
        .replace(/<sup>(\d+)<\/sup>/gi, (_, digits) => digits.replace(/\d/g, (digit: string) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[parseInt(digit)]))
        .replace(/<sub>(\d+)<\/sub>/gi, (_, digits) => digits.replace(/\d/g, (digit: string) => "₀₁₂₃₄₅₆₇₈₉"[parseInt(digit)]));

    return decode(html.replace(/<br\s*\/?>/gi, " ").replace(/<\/?[a-z][^>]*>/gi, ""))
        .normalize("NFC")
        .replace(/[“”]/g, "\"")
        .replace(/[‘’]/g, "'")
        .replace(/\s+/g, " ")
        .trim();
}

// j-archive uses placeholders like "=" or "..." for missing text
function isBlank(text: string) {
    return /^[\s=.-]*$/.test(text);
}

function parseCategoryHeaders(roundHTML: string) {
    return roundHTML.split("<td class=\"category\">").slice(1).map(headerHTML => {
        const intro = cleanHTML(headerHTML.match(/<td class="category_comments">([\s\S]*?)<\/td>/)?.[1] || "");

        return {
            name: cleanHTML(headerHTML.match(/<td class="category_name">([\s\S]*?)<\/td>/)?.[1] || ""),
            ...(intro && { intro: intro })
        };
    });
}

// "(Jimmy of the Clue Crew reports from Rome.) This city..."
const PRESENTER_NOTE_REGEX = /^\((?:hi\b[^()]*|[^()]*\bclue\b[^()]*|[^()]*[.!?]["']?)\)(?=\s*\S)/i;

// "the film seen here" or "[audio clue]"
const MEDIA_REGEX = /\b(?:seen|pictured|shown|heard|featured|highlighted|depicted)\b.{0,30}\bhere\b|\[/i;

const FIRST_PERSON_REGEX = /\b(?:I|[Mm]e|[Mm]y|[Mm]ine|[Mm]yself|[Ww]e|[Oo]urs?|[Uu]s)\b/;

// clueName matches j-archive's element IDs, i.e. "J_1_1" or "FJ"
function parseClueText(html: string, clueName: string) {
    const questionHTML = html.match(new RegExp(`<td id="clue_${clueName}" class="clue_text"[^>]*>([\\s\\S]*?)<\\/td>`))?.[1] || "";

    // the correct response lives in a hidden sibling cell with the same ID plus an "_r" suffix
    const answerHTML = html.match(new RegExp(`<td id="clue_${clueName}_r" class="clue_text"[^>]*>[\\s\\S]*?<em class="correct_response">([\\s\\S]*?)<\\/em>`))?.[1] || "";

    const text = cleanHTML(questionHTML);
    const question = text.replace(PRESENTER_NOTE_REGEX, "").trim();
    const answer = cleanHTML(answerHTML);

    // not every clue gets revealed before the round ends
    if (isBlank(question) || isBlank(answer)) {
        return;
    }

    // someone presenting a clue by video usually talks about where they are or what they're holding
    const isAboutPresenter = (question !== text) && FIRST_PERSON_REGEX.test(question.replace(/"[^"]*"/g, ""));

    // these clues aren't playable as text-only trivia
    const needsMedia = MEDIA_REGEX.test(question) || isAboutPresenter;

    return { question: question, answer: answer, ...(needsMedia && { media: true }) };
}

// parses one board (single or double jeopardy) out of a game page. roundPrefix is "J" or "DJ" to match j-archive's clue IDs
function parseRound(roundHTML: string, roundPrefix: string, { gameID, airDate }: GameListing): TriviaCategorySchema[] {
    const categories = parseCategoryHeaders(roundHTML).map(({ name, ...optionalFields }, categoryIndex) => {
        const airing: TriviaCategoryAiringSchema = { id: `${gameID}_${roundPrefix}_${categoryIndex + 1}`, air_date: airDate, ...optionalFields, clues: [] };
        return { name: name, airings: [airing] };
    });

    for (const clueHTML of roundHTML.split("<td class=\"clue\">").slice(1)) {
        const [_, column, row] = clueHTML.match(new RegExp(`<td id="clue_${roundPrefix}_(\\d+)_(\\d+)" class="clue_text"`)) || [];
        const clueID = clueHTML.match(/clue_id=(\d+)/)?.[1];
        const clueText = parseClueText(clueHTML, `${roundPrefix}_${column}_${row}`);

        if (clueID && clueText) {
            categories[parseInt(column) - 1]?.airings[0].clues.push({ id: parseInt(clueID), ...clueText, difficulty: parseInt(row) as TriviaClueDifficulty });
        }
    }

    return categories.filter(category => category.name && category.airings[0].clues.length);
}

function parseFinalJeopardy(roundHTML: string, { gameID, airDate }: GameListing): TriviaFinalClueSchema | undefined {
    const header = parseCategoryHeaders(roundHTML)[0];
    const clueText = parseClueText(roundHTML, "FJ");

    if (header?.name && clueText) {
        const { name, ...optionalFields } = header;
        return { id: gameID, category_name: name, ...optionalFields, ...clueText, air_date: airDate };
    }
}

function parseGame(gameHTML: string, game: GameListing): ScrapedGame {
    const [otherRoundsHTML, finalJeopardyHTML = ""] = gameHTML.split("id=\"final_jeopardy_round\"");
    const [jeopardyHTML, doubleJeopardyHTML = ""] = otherRoundsHTML.split("id=\"double_jeopardy_round\"");

    return {
        categories: [...parseRound(jeopardyHTML, "J", game), ...parseRound(doubleJeopardyHTML, "DJ", game)],
        finalClue: parseFinalJeopardy(finalJeopardyHTML, game)
    };
}

async function getGameList(sinceYear: number) {
    const sinceDate = `${sinceYear}-01-01`;
    const seasonListHTML = await fetchPage(`${J_ARCHIVE_BASE_URL}/listseasons.php`);

    // each season row looks like: <a href="showseason.php?season=41">Season 41</a></td><td class="left_padded">2024-09-09 to 2025-07-25</td>
    const seasonMatches = seasonListHTML.matchAll(/showseason\.php\?season=(\d+)"[^>]*>[^<]*<\/a><\/td><td[^>]*>\d{4}-\d{2}-\d{2} to (\d{4}-\d{2}-\d{2})/g);

    let games: GameListing[] = [];

    for (const [_, season, endDate] of seasonMatches) {
        if (endDate < sinceDate) {
            continue;
        }

        const seasonHTML = await fetchPage(`${J_ARCHIVE_BASE_URL}/showseason.php?season=${season}`);

        // each game row looks like: <a href="showgame.php?game_id=9262" ...>&#35;9385, aired&#160;2025-07-25</a>
        for (const [_, gameID, airDate] of seasonHTML.matchAll(/showgame\.php\?game_id=(\d+)"[^>]*>[^<]*?aired(?:&#160;|&nbsp;|\s)*(\d{4}-\d{2}-\d{2})/g)) {
            if (airDate >= sinceDate) {
                games.push({ gameID: parseInt(gameID), airDate: airDate });
            }
        }
    }

    return games.sort((a, b) => a.airDate.localeCompare(b.airDate));
}

async function scrapeGames(sinceYear: number) {
    const gameList = await getGameList(sinceYear);

    let scrapedGames: ScrapedGame[] = [];

    for (const game of gameList) {
        scrapedGames.push(parseGame(await getGamePage(game.gameID), game));
        debugLog(LogCategory.TriviaDatabase, `scraped game ${scrapedGames.length}/${gameList.length} (aired: ${game.airDate})`, LogVerbosity.Normal);
    }

    return scrapedGames;
}

// ======================
// db update
// ======================

async function updateTriviaDatabase(categories: TriviaCategorySchema[], finalClues: TriviaFinalClueSchema[]) {
    if (!process.env.MONGO_CONNECTION_STRING) {
        throw new Error(formatDebugLog("can't update the trivia database without a mongo connection"));
    }

    const db = new MongoClient(process.env.MONGO_CONNECTION_STRING).db(TRIVIA_DB_NAME);
    const categoryCollection = db.collection(CATEGORY_COLLECTION_NAME);
    const finalClueCollection = db.collection(FINAL_CLUE_COLLECTION_NAME);

    await categoryCollection.createIndex({ name: 1 }, { unique: true });
    await finalClueCollection.createIndex({ id: 1 }, { unique: true });

    const existingAiringIDs = new Set(await categoryCollection.distinct("airings.id"));
    const existingFinalClueIDs = new Set(await finalClueCollection.distinct("id"));

    // every airing of the same category is stored together
    const newAirings: AnyBulkWriteOperation[] = categories
        .filter(({ airings }) => !existingAiringIDs.has(airings[0].id))
        .map(({ name, airings }) => ({ updateOne: { filter: { name: name }, update: { $push: { airings: airings[0] } } as any, upsert: true } }));

    const newFinalClues = finalClues.filter(finalClue => !existingFinalClueIDs.has(finalClue.id));

    if (newAirings.length) {
        await categoryCollection.bulkWrite(newAirings);
    }

    if (newFinalClues.length) {
        await finalClueCollection.insertMany(newFinalClues as any[]);
    }

    console.log(`added ${newAirings.length} new airings and ${newFinalClues.length} new final clues to "${TRIVIA_DB_NAME}"`);
}

// usage: npx tsx server/api-requests/trivia-db-utils.ts <year> [--write]
// scrapes every game since the given year. without --write, the results are only saved to a preview file
async function runCli() {
    const sinceYear = parseInt(process.argv[2]);
    if (!sinceYear) {
        throw new Error(formatDebugLog("missing the year to start scraping from"));
    }

    fs.mkdirSync(SAVED_GAMES_DIRECTORY, { recursive: true });

    const scrapedGames = await scrapeGames(sinceYear);
    const categories = scrapedGames.flatMap(game => game.categories);
    const finalClues = scrapedGames.flatMap(game => game.finalClue || []);

    console.log(`found ${categories.length} airings and ${finalClues.length} final clues`);

    if (process.argv.includes("--write")) {
        await updateTriviaDatabase(categories, finalClues);
    }
    else {
        fs.writeFileSync(PREVIEW_PATH, JSON.stringify({ categories, finalClues }, null, 2));
        console.log(`nothing was written to mongo, see ${PREVIEW_PATH} for the results`);
    }

    // the mongo client keeps the event loop alive, so end the process explicitly
    process.exit(0);
}

runCli().catch(e => {
    console.error(e);
    process.exit(1);
});
