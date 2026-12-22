import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, ".", "PORT");

    return {
        plugins: [react()],
        server: {
            port: parseInt(env.PORT) || 3000,
            open: true,
            fs: {
                // the shared package is linked from outside of this project
                allow: [".", "../shared"]
            }
        },
        build: {
            // the server serves the client from this folder
            outDir: "build",
            sourcemap: true,

            // players join from whatever phone they have, so support older browsers than vite does by default
            target: ["es2020", "chrome87", "edge88", "firefox78", "safari14"]
        }
    };
});
