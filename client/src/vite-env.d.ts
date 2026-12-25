
// these types cover import.meta.env, and allow us to import assets (i.e. MP3 files) as though they were node modules
/// <reference types="vite/client" />

interface ImportMetaEnv {
    readonly VITE_OFFLINE?: string;
    readonly VITE_SERVER_PORT?: string;
}
