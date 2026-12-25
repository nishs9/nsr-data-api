import { 
    S3Client, 
    GetObjectCommand, 
    HeadObjectCommand, 
    ListObjectsV2Command 
} from '@aws-sdk/client-s3';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { ReadableStream } from 'stream/web';
import sqlite3 from 'sqlite3';
import { open, type Database } from 'sqlite';
import { pathToFileURL } from 'node:url';

const DB_DIR = "db/";
const DB_PATH = path.join(process.cwd(), 'db', 'nfl_stats.db');
const TMP_DB_PATH = `${DB_PATH}.tmp`;
const CACHE_FILE = path.join(process.cwd(), 'db', '.db_cache_info');

const SIM_RESULTS_DB_PREFIX = 'nfl_comp_sim_results_';
const SIM_RESULTS_DB_PATH = path.join(process.cwd(), 'db', 'nfl_sim_results.db');
const TMP_SIM_RESULTS_DB_PATH = `${SIM_RESULTS_DB_PATH}.tmp`;

export function getDbConn(): Promise<Database> {
    let connectionPromise = open({
        filename: `${pathToFileURL(DB_PATH).href}?immutable=1`,
        driver: sqlite3.Database,
        mode: sqlite3.OPEN_READONLY | sqlite3.OPEN_URI,
    });
    return connectionPromise;
}

export function getSimDbConn(): Promise<Database> {
    return open({
        filename: `${pathToFileURL(SIM_RESULTS_DB_PATH).href}?immutable=1`,
        driver: sqlite3.Database,
        mode: sqlite3.OPEN_READONLY | sqlite3.OPEN_URI,
    });
}


interface CacheInfo {
    lastModified: string;
    etag: string;
}

export async function initDb(): Promise<void> {
    
    // Check if R2 credentials are configured
    const hasR2Config = process.env.R2_ENDPOINT && 
                        process.env.R2_BUCKET_NAME && 
                        process.env.R2_ACCESS_KEY_ID && 
                        process.env.R2_SECRET_ACCESS_KEY;
    const hasLocalDbFile = fs.existsSync(DB_PATH)
    const hasMdCacheFile = fs.existsSync(CACHE_FILE)

    const client = new S3Client({
        region: 'auto',
        endpoint: process.env.R2_ENDPOINT,
        credentials: {
            accessKeyId: process.env.R2_ACCESS_KEY_ID!,
            secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
        },
    });

    if (!hasR2Config || process.env.ENV === "local") {
        if (hasLocalDbFile) {
            console.log("✓ Using local DB file!")
            // TODO: clean this logic up so we don't always download sim results db
            getSimEngineDb(client);
            return;
        } else {
            throw new Error("No local DB file found and R2 credentials not configured")
        }
    }
    
    getMainStatsDb(client, hasLocalDbFile, hasMdCacheFile);
    getSimEngineDb(client);
}

async function getMainStatsDb(client: S3Client, hasLocalDbFile: boolean, hasMdCacheFile: boolean): Promise<void> {
    try {
        const headCommand = new HeadObjectCommand({
            Bucket: process.env.R2_BUCKET_NAME,
            Key: 'nfl_stats.db',
        });

        const headResponse = await client.send(headCommand);
        const remoteLastModified = headResponse.LastModified?.toISOString();
        const remoteETag = headResponse.ETag;

        let shouldDownload = true;
        if (hasMdCacheFile && hasLocalDbFile) {
            const cacheInfo: CacheInfo = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
            if (cacheInfo.lastModified === remoteLastModified && cacheInfo.etag === remoteETag) {
                shouldDownload = false;
                console.log("Existing, up-to-date DB found. Skipping download...");
            }
        }

        if (shouldDownload) {
            console.log("Downloading updated DB file from R2");

            if (!fs.existsSync(DB_DIR)) {
                console.log("Setting up the database directory...")
                fs.mkdirSync(DB_DIR);
            }

            const getCommand = new GetObjectCommand({
                Bucket: process.env.R2_BUCKET_NAME,
                Key: 'nfl_stats.db',
            });

            const getResponse = await client.send(getCommand);
            const responseBody = getResponse.Body;
            if (responseBody) {
                const dbStream = responseBody instanceof Readable 
                    ? responseBody 
                    : Readable.fromWeb(responseBody as ReadableStream);

                await pipeline(dbStream, fs.createWriteStream(TMP_DB_PATH));

                if (getResponse.ContentLength != null &&
                    fs.statSync(TMP_DB_PATH).size !== getResponse.ContentLength) {
                        fs.rmSync(TMP_DB_PATH);
                        throw new Error("Downloaded DB from R2 did not match ContentLength!");
                }

                fs.renameSync(TMP_DB_PATH, DB_PATH);

                if (remoteLastModified === undefined && remoteETag === undefined) {
                    throw new Error("Missing LastModified and ETag from R2 response");
                }

                const cacheInfo: CacheInfo = {
                    lastModified: remoteLastModified!,
                    etag: remoteETag!,
                };
                fs.writeFileSync(CACHE_FILE, JSON.stringify(cacheInfo));

                console.log("DB file downloaded and saved successfully");
            }
        }
    } catch (error) {
        console.error("Error downloading DB file:", error);
        if (fs.existsSync(TMP_DB_PATH)) {
            fs.rmSync(TMP_DB_PATH);
        }
        if (fs.existsSync(DB_PATH)) {
            console.log("Using local DB file since there was an error downloading from R2");
            return;
        }
        throw new Error("Failed to download DB file from R2 and no local fallback available");
    }
}

async function getSimEngineDb(client: S3Client) {
    let continuationToken: string | undefined;
    let latest: { key: string; lastModified: Date } | undefined;

    do {
        const page = await client.send(new ListObjectsV2Command({
            Bucket: process.env.R2_BUCKET_NAME,
            Prefix: SIM_RESULTS_DB_PREFIX,
            ContinuationToken: continuationToken,
        }));

        for (const obj of page.Contents ?? []) {
            if (!obj.Key || !obj.LastModified) continue;
            if (!latest || obj.LastModified > latest.lastModified) {
                latest = { key: obj.Key, lastModified: obj.LastModified };
            }
        }

        continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (continuationToken);

    if (!latest) {
        console.error(`Unable to find any valid sim engine DB files!`);
    } else {
        const db_key = latest.key;
        const getCommand = new GetObjectCommand({
            Bucket: process.env.R2_BUCKET_NAME,
            Key: db_key,
        });
        const getResponse = await client.send(getCommand);
        const responseBody = getResponse.Body;
        if (responseBody) {
            const dbStream = responseBody instanceof Readable 
                ? responseBody 
                : Readable.fromWeb(responseBody as ReadableStream);

            await pipeline(dbStream, fs.createWriteStream(TMP_SIM_RESULTS_DB_PATH));

            if (getResponse.ContentLength != null &&
                fs.statSync(TMP_SIM_RESULTS_DB_PATH).size !== getResponse.ContentLength) {
                    fs.rmSync(TMP_SIM_RESULTS_DB_PATH);
                    throw new Error("Downloaded sim results DB from R2 did not match ContentLength!");
            }

            fs.renameSync(TMP_SIM_RESULTS_DB_PATH, SIM_RESULTS_DB_PATH);

            console.log("Sim results DB file downloaded and saved successfully");
        }
    }
}